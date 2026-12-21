# Strictly: system architecture

This is the design the crew was built from. Where the build differs, the code wins:

- The Reviewer agent and the dashboard were not built. A tier B change goes to a person with the evidence card in its pull request, and the morning report and the run log take the place of the dashboard.
- The Planner orders the queue by fixed rules. The check for an agent's proposed order is there, but no agent is wired to it. Its history of earlier nights comes from the ledger: an item that failed on two earlier nights is set aside, and a file whose crew pull request from an earlier night still waits for a person is left out of the survey. No lessons are carried from one night to the next.
- The Reporter agent is a Tirion turn that may read files but not change any, started through Omega's subagent runner in the night's last step, instead of an Omega agent step. Its paragraph must pass the number check, and the fixed template is the fallback.
- A night has one pass over its queue; there is no second pass.
- The state lives in several SQLite files under `state/` (items, ledger, night journal) instead of one database.
- `verify-run` checks the run log: the hash chain, the order, the times and the untouched span. The promotion ledger's chain is checked when the morning report is written, and the provenance check runs before every merge.
- For a tier B change the CI proof receipt does not pass, so the kernel rejects it; the hand-over reason names the tier instead of the kernel's verdict.

## 1. Repos, projects and accounts
| Thing | Purpose |
|---|---|
| `strictly` (public, MIT) | The Omega crew, built with Tirion. It has its own SonarQube Cloud project, analysed in CI with coverage, and its `main` must pass the gate. It holds the `runs/` logs. |
| Target fork (public; candidates: nestjs/swagger and strophe/strophejs) | The codebase the crew works on. The event allows forks ("a fork, a sample app or your own repo"). It has its own SonarQube project with PR analysis and coverage. Branch protection requires CI and the SonarQube check. |
| SonarQube Cloud organisation (Free plan) | EU region (`sonarcloud.io`). One user token, two projects. The gate is Sonar way, which is read-only, and the default profile is Sonar way core. We never change gate or profile settings. |
| GitHub tokens | A fine-grained PAT for the fork: Contents RW, Pull requests RW, Issues RW, Checks R, Metadata R. A second PAT for the crew repo is only needed if the report is posted there. |
| Model access | A Gemini API key from Google AI Studio. Tirion reads it from its own credential store through its Google provider profile; Omega uses it as `google:<model>` with `GEMINI_API_KEY`. |

## 2. The crew at a glance
```mermaid
flowchart LR
  subgraph OMEGA["Omega night shift (WSL2) - one durable epoch per night"]
    S["Surveyor (tools)<br/>strict errors, shortcuts + git age,<br/>SonarQube open issues"] --> P["Planner (agent + fallback)<br/>order + brief"]
    P --> M["Migrator = Tirion (headless)<br/>the only code writer"]
    M --> V["Prover (tools)<br/>scope, guard, strict, emit proof"]
    V -- "findings: resume the same Tirion session" --> M
    V -- "tier A or B" --> G["Gatekeeper (tools)<br/>PR, checks on head SHA,<br/>repair tasks"]
    G -- "repair task" --> M
    G -- receipts --> K{"Omega promotion kernel<br/>decidePromotion"}
    K -- "needs human" --> R["Reviewer (adversarial verifier)<br/>notes on the PR"]
    G --> L[("Ledger (SQLite) +<br/>hash-chained events.jsonl")]
    L --> RP["Reporter (agent over ledger facts)<br/>morning report + dashboard"]
  end
  G -- "push + PR" --> GH[("GitHub fork<br/>branch protection")]
  GH -- "CI: build, tests+coverage,<br/>ratchet, proof re-check" --> GH
  GH -- analysis --> SQ[("SonarQube Cloud")]
  SQ -- "PR gate, conditions, new issues" --> G
  SQ -- "open issues" --> S
  K -- "promote: merge (head SHA)" --> GH
```

The rule: LLMs suggest and explain; code enforces. Omega's team verifiers are advisory: a rejected answer still counts as succeeded (Omega cookbook, recipe 46). So every gate, guard, tier and merge decision is deterministic code, or Omega's promotion kernel working over receipts.

## 3. Roles
| Role | Omega construct | Input | Output | LLM? |
|---|---|---|---|---|
| Surveyor | `toolStep` | Target worktree at the base SHA; the SonarQube project | `WorkItem[]`: job, file, strict errors by flag, shortcuts with git age, open SonarQube issues | No |
| Planner | `agentStep` with a deterministic fallback | `WorkItem[]` plus ledger history (past failures, lessons) | An ordered queue and a `Brief` per item | Optional, small model |
| Migrator | `toolStep` that runs `tirion` through `CommandSubagentRunner` | `Brief` (plus findings in repair rounds) | A changed worktree, the Tirion session ID, result JSON | Tirion |
| Prover | `toolStep` | Base SHA plus worktree | `ProofResult`: scope, guard, strict, emit (`js`, `dts`), tier, findings | No |
| Gatekeeper | `toolStep`s | `ProofResult` plus worktree | PR (idempotent), checks on the head SHA, repair tasks, receipts | No |
| Reviewer | `agentStep` via `createModelAdversarialVerifier` | Tier B diff plus emit diff | Risk notes (an advisory receipt) | Yes |
| Reporter | `agentStep` over ledger facts | `NightFacts` | Morning report narrative; every number is validated against the facts | Yes |

Every handoff is logged as `handoff <from> -> <to>` with a one-line summary, so the log shows who passed what to whom.

## 4. One item's lifecycle: six saved steps
| Step | Name | Role | Saved result |
|---|---|---|---|
| 1 | `survey` | Surveyor | Fresh errors and issues for this file at the current base SHA |
| 2 | `brief` | Planner | The brief text |
| 3 | `fix` | Migrator (Tirion) | Tirion session ID, the worktree tree hash, Tirion's final message |
| 4 | `prove` | Prover | `ProofResult` and the tier |
| 5 | `gate` | Gatekeeper | PR number, head SHA, check results, SonarQube gate; up to 2 repair rounds (each goes back through `fix` and `prove`) |
| 6 | `promote` | Gatekeeper + kernel | The promotion decision; merged, needs-human or issue; ledger row |

After a restart the log says "picked up again from step N of 6", where N is the first step that wasn't saved as done.

```mermaid
sequenceDiagram
  participant N as npm run night (supervisor)
  participant E as Night epoch (runOmegaDurableTaskEpoch + SQLite journal)
  participant W as Item workflow (defineWorkflow + AgentWorkflowRunner + checkpoint)
  participant T as Tirion (CommandSubagentRunner)
  N->>E: start, or resume, night <date>
  E->>E: step "plan": survey + order (saved)
  loop each item (one epoch step per item)
    E->>W: run, or resume from its checkpoint
    W->>W: 1 survey, 2 brief
    W->>T: 3 fix (brief on stdin, fail-on-ask, result-json)
    T-->>W: session id, edits
    W->>W: 4 prove, 5 gate (PR, checks, up to 2 repairs), 6 promote
    Note over W: on workflow.checkpointed, write state/items/<id>.ckpt.json (temp file, then rename)
  end
  E->>E: step "report" (morning report + dashboard)
  Note over N,E: after kill -9 and a restart, finished items are skipped<br/>and the current item resumes at its first unsaved step
```

## 5. The Prover
All checks use the TypeScript compiler API from the target's own `node_modules/typescript`, loaded with `createRequire(<target>/package.json)`, so the proof uses exactly the compiler the project uses.

### 5.1 Scope
`git diff --name-only <base>..<worktree>` must be a subset of:
- the target file;
- plus `strict-files.json` (ratchet job only), and it must change by exactly one added entry, equal to the target file, in the list of the item's flag (the file holds one list per flag, e.g. `{"noImplicitAny": [], "strictNullChecks": []}`);
- plus test files, only in a repair round triggered by a SonarQube coverage failure.

Anything else is BLOCKED: `package.json`, lockfiles, configs, CI, other source files.

### 5.2 Guard: syntax-tree counts in the target file, before and after
| New occurrence of | Effect |
|---|---|
| `any` (keyword type node), `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `eslint-disable` comments, `NOSONAR` | BLOCKED (Tirion retries with the finding; it never merges) |
| `as unknown as` (double cast), non-null `!` | Tier B at best |
| `!:` definite-assignment assertion | Tier B, except on decorator-injected fields (a property with a decorator), the framework idiom |
| More than 3 new plain `as` casts | Tier B at best |

Every count goes on the evidence card. The "cheats blocked" counter in the report is the number of BLOCKED guard results.

### 5.3 Strict check
- Parse the project's build tsconfig (e.g. `tsconfig.build.json`) with `getParsedCommandLineOfConfigFile`.
- The campaign's flags are `ratchet.flags`, by default `noImplicitAny` then `strictNullChecks` (the crash-catcher). Before the first night we measure how much work each flag finds on the target, and drop a flag that finds almost nothing. The Surveyor still reports the rest of `strict`.
- For each flag in `strict-files.json`, create a program with that flag on and keep the diagnostics per file:
  - every job: every file in that flag's list stays at zero;
  - ratchet: the target file must also be at zero under the item's flag (that's what earns its list entry);
  - shortcut and sonar: the target file's count must not go up.
- The normal, non-strict build must still type-check: no file gains an error, so the head can't break the project.
- `strictly ratchet-check` runs the first check above in the fork's CI, so the lists can only grow.

### 5.4 Emit proof
1. Emit the whole project twice, at the base and at the head, with the project's real build options. Override only `sourceMap`, `inlineSourceMap` and `declarationMap` to false, and capture the outputs in memory through the `writeFile` callback. The base emit is cached per base SHA.
2. Normalise every `.js` and `.d.ts` file:
   - parse it, then print it with `createPrinter({ removeComments: true, newLine: LineFeed })`, which normalises positions, whitespace and comments;
   - count a small set of comment markers that can matter at runtime (`#__PURE__`/`@__PURE__`, `webpackChunkName`, `@vite-ignore`), and compare them separately.
3. Compare the set of output files and their normalised text.
   - JavaScript: `IDENTICAL` or `CHANGED(files, diff)`.
   - Declarations: `IDENTICAL` or `CHANGED(files, diff)`.

### 5.5 Tiering: a pure function with table tests
| Condition | Tier |
|---|---|
| Scope violated, guard BLOCKED, strict errors left, or the build broken | BLOCKED: retry with the findings (up to `maxAttemptsPerItem` times), then C |
| JS IDENTICAL, `.d.ts` IDENTICAL, strict-clean, guard clean, scope clean | A: may merge on its own once the gate passes and the kernel promotes |
| Anything else: JS CHANGED, `.d.ts` CHANGED, or the guard pushes to B | B: PR for a human; tests and the SonarQube gate (coverage included) must pass |
| No safe fix within the caps | C: a GitHub issue that shows the failed proof |

### 5.6 What the proof covers
- Covered: what `tsc` emits under the project's own configuration.
  - A changed type that changes runtime output is caught. Examples: decorator metadata under `emitDecoratorMetadata`, which NestJS and Swagger read at runtime; import elision; `const enum` inlining.
  - That is a feature: the evidence card says why a "type-only" fix actually changed runtime code.
- Not covered:
  - other transpilers (SWC, esbuild, Babel) and custom transformers. The Surveyor detects these and the card says so; we pick a target built with `tsc`;
  - code loaded with `eval`.

### 5.7 Self-test corpus (run in CI as tests)
At least 25 fixture pairs (`before.ts`/`after.ts` plus a tsconfig), each with its expected tier:
- type-only annotation: A;
- `any` replaced by a precise type: A;
- an added runtime guard: B (JS CHANGED);
- decorator metadata changed: B;
- an import that is no longer elided: B;
- a new `any`: BLOCKED;
- a new `@ts-ignore`: BLOCKED;
- a new `!`: B;
- `!:` on a decorated field: A;
- `!:` elsewhere: B;
- 4 new `as` casts: B;
- an exported signature narrowed: B (`.d.ts` CHANGED);
- an extra file touched: BLOCKED;
- a `strict-files.json` entry that doesn't match the file: BLOCKED;
- a comment-only change: A;
- a `#__PURE__` marker change: B;
- and more.

## 6. Gatekeeper, SonarQube and promotion
### 6.1 Pull request
- Branch: `strictly/<night>/<job>/<path-slug>`; for ratchet items the job part includes the flag, e.g. `ratchet-strictnullchecks`. Deterministic, so a restart finds it instead of making a new one.
- Commit: contains exactly the tree Tirion produced (section 6.6). The commit message carries the trailer `Tirion-Session: <id>`.
- PR: title `strictly(<job>): <path>`, with the labels `strictly` and `tier-a` or `tier-b`. The body is the evidence card:
  - the proof: JS and types identical or changed, guard counts, strict flags, scope;
  - the Tirion session;
  - the SonarQube result;
  - Omega item, night and attempt.
- Find before create: search open and closed PRs by head branch first.

### 6.2 Waiting for checks on the exact head SHA
- GitHub: `GET /repos/{o}/{r}/commits/{headSha}/check-runs`. This covers the CI jobs and the SonarQube check run, which is bound to that SHA.
- SonarQube detail:
  - `GET /api/qualitygates/project_status?projectKey=...&pullRequest=N` gives the gate and its failing conditions;
  - `GET /api/issues/search?componentKeys=...&pullRequest=N&resolved=false` gives the new issues.
- An unknown, missing or timed-out result (after `gateTimeoutMin`, default 25) counts as a fail. The log line is `quality gate: PASSED|FAILED (<conditions>)`.
- Sequential processing: the crew handles one item at a time, so `main` only moves through our own merges. Branch protection can therefore require branches to be up to date without causing churn.

### 6.3 Repair loop
A failed condition or a new SonarQube issue becomes a repair task: the next turn of the same Tirion session (`--resume <id>`, or a new session with the full context if resuming fails). Examples:
- "SonarQube: coverage on new code is 61% (below 80%) for lines 40-58. Add tests that exercise them."
- "SonarQube rule S4325 at line 12: unnecessary type assertion. Fix it without changing behaviour."

Every repair goes through `prove` again, at most `maxRepairRounds` times (default 2). After that, the item becomes Tier B needs-human (if the proof is fine), or C.

### 6.4 Promotion
Receipts per head SHA (Omega cookbook, recipe 59):

| Receipt | Issuer | Independent? | Trust |
|---|---|---|---|
| CI proof re-check (`strictly prove` in GitHub Actions) | GitHub Actions | Yes | Deterministic, high |
| SonarQube quality gate on the PR | SonarQube Cloud | Yes | Third party, high |
| Local Prover result | Crew | Not independent of the crew | Informational |
| Reviewer notes (Tier B) | LLM | Yes, but weak | Advisory only |

- `decidePromotion` takes ground-truth receipts made with `createGroundTruthReceipt`. Each receipt names its verifier: an id, an oracle kind, a trust tier, and whether it is independent of the producer (Tirion).
  - The CI proof re-check is an `execution` verifier at `strong`, and the SonarQube gate a `static_analysis` verifier at `medium`; both are independent.
  - The Reviewer is a `model_judge` at `weak`, not independent.
  - A contract for subject kind `code` requires `medium` and allows only `execution` and `static_analysis`.
- With both high receipts passing, the kernel promotes. A failed receipt rejects (`failed_receipt`), a model-only review rejects (`weak_only_verification`), and no receipts return "needs human" (`no_receipt`). The Omega check in `spikes/omega-check.ts` covers all four cases.
- Tier A needs both high receipts passed; Tier B always ends as "needs human".
- Each decision is appended to the promotion ledger from `createPromotionLedger`: a hash-chained JSONL file in `state/` with its own `verifyChain`, which `verify-run` calls. It detects an edited entry but not a removed last entry, so the morning report records the ledger size and the hash of the last entry.

### 6.5 Three locks on merging
1. GitHub branch protection on the fork's `main` requires `build-test`, `strictly-ratchet`, `strictly-proof` and the SonarQube check.
2. Omega's kernel must promote; unknown counts as a fail. The merge is `PUT /pulls/{n}/merge` with `sha: headSha` and `merge_method: squash`, so GitHub refuses if the head moved.
3. Provenance: the PR head commit's tree must equal the tree recorded after the last Tirion session (section 6.6).

### 6.6 Provenance check
- After every Tirion session, the Migrator records `git write-tree` of the worktree, the session ID and the round in the ledger.
- The Gatekeeper commits that exact tree. Before merging, it checks that the PR head's tree equals the last recorded Tirion tree.
- This proves that Omega never edits code; the claim is "every change came from a Tirion session".
- `verify-run` re-checks it for every merged PR.

## 7. Durability, pull-the-plug and the untouched clock
### 7.1 Structure
- One Omega durable epoch per night (`runOmegaDurableTaskEpoch`, with `SqliteOmegaDurableTaskJournalStore` at `state/journal.db`):
  - the step `plan` (survey plus order, saved);
  - one step per item (`item:<id>`);
  - the step `report`.
  - A second pass with newly surveyed items becomes the epoch `<night>:pass-2`.
- One `defineWorkflow` per item (the 6 steps), run by `AgentWorkflowRunner`:
  - save `event.checkpoint` on `workflow.checkpointed` to `state/items/<id>.ckpt.json` (write a temp file, then rename);
  - resume with `runner.resume(workflow, {input}, {checkpoint})`;
  - expensive tool calls go through the SQLite tool journal (`runId = <night>:<item>:a<attempt>`, Omega cookbook, recipe 39).
- The step that was in flight re-runs after a crash, so every step is idempotent.
  - Omega enforces this: on resume, the item runner's journal refuses to run a started tool step again unless its tool is annotated `idempotent` or read-only ("its external effect is indeterminate"). Every tool step carries the annotation, and `fix` earns it by resetting the worktree first.
  - A night epoch step that was running when the process died keeps its claim for ten minutes. The supervisor checks that the old process is gone (the lock file names a process that no longer exists) and passes that step in `takeOverStepIds`, so the night goes on at once.
  - `fix` after a kill: reset the worktree to the base SHA and start a fresh Tirion session with the same brief. Resuming the interrupted session would give Tirion a history that no longer matches the files. The interrupted session ID stays in the ledger.
  - A step that finished is never run again; only the step that was in flight runs again.

### 7.2 Side effects (no duplicates)
- Every side effect (push, PR, label, comment, merge, issue, report) is journaled: first an intent row, then a done row with the result, keyed by `<night>:<item>:<effect>[:<round>]`.
- On resume, an intent without a done row triggers a look-up before any redo: does the branch exist? Is there a PR for that head? Is it already merged?

### 7.3 Supervisor and the untouched clock
- `npm run night` starts a small supervisor that runs `strictly shift` and restarts it after a crash (up to N times). Each restart is logged as `auto-restart`.
- Manual actions, such as a human killing the process or a human restart, are logged as `manual`.
- The event counts a run as "6 hours in a row without touching the agents", and answering a prompt counts as touching. Tirion therefore runs with `fail-on-ask`.
- The crew logs `6 h untouched: reached`.
- The plug test happens after that point, or in a separate run.
- When a restart finds an unfinished night, the crew logs `process stopped` (with the last event time), then `picked up again from step N of 6`.

### 7.4 Stop switches
- A `STOP` file finishes the current step, skips the rest and still writes the report.
- Caps: items, merges and model requests per night (`maxModelRequestsPerNight`), plus a per-item timebox.
- Pacing (`paceSecondsBetweenItems`) spreads model calls across the night.

## 8. Data model
SQLite, in `state/strictly.db`:

| Table | Key fields |
|---|---|
| `nights` | night, startedAt, endedAt, baseSha, config hash |
| `items` | id (`<job>:<path>`, or `ratchet:<flag>:<path>`), night, job, flag, path, status, tier, attempts, prNumber |
| `tirion_sessions` | item, round, sessionId, startedAt, endedAt, exitCode, treeHash, requests (if reported) |
| `proofs` | item, round, headTree, scope, guard JSON, strict JSON, jsResult, dtsResult, tier |
| `checks` | item, headSha, name, conclusion, details |
| `receipts` | item, headSha, kind, issuer, independent, passed, payload hash |
| `effects` | key, kind, state (`intent`/`done`), result |

TypeScript types, in `src/types.ts`:
```ts
type Job = "shortcut" | "ratchet" | "sonar" | "types";
// id = "<job>:<path>", or "ratchet:<flag>:<path>" for ratchet items
type WorkItem = { id: string; job: Job; flag?: string; path: string; strictErrors: Record<string, number>;
  shortcuts: { kind: string; line: number; ageDays: number }[]; sonarIssues: SonarIssueRef[] };
type Tier = "A" | "B" | "C" | "BLOCKED";
type ProofResult = { scopeOk: boolean; guard: GuardCounts; strictClean: boolean; buildOk: boolean;
  js: "IDENTICAL" | "CHANGED"; dts: "IDENTICAL" | "CHANGED"; changedFiles: string[]; tier: Tier; findings: string[] };
type ItemOutcome = { id: string; status: "merged" | "needs_human" | "issue" | "skipped" | "error";
  tier: Tier; prNumber?: number; rounds: number; durationMs: number };
```

## 9. Logs and the run record
For each night, the folder `runs/<YYYY-MM-DD>/` holds:
- `night-shift.log`: human-readable, in the style of the hackathon's sample log;
- `events.jsonl`: machine-readable and hash-chained;
- `morning-report.md`;
- `dashboard.html`.

`runs/night-shift.log` is a copy of the submitted night's log, at the path the sample uses.
- Human log line:
  - format: `YYYY-MM-DD HH:mm:ss IST  [role]  message`, e.g. `[migrator]  ratchet lib/x.ts, step 3/6: Tirion session 7c1e finished`;
  - phrases from the sample log are used exactly: `process stopped`, `picked up again from step N of M`, `quality gate: PASSED`, `morning report sent`.
- Event: `{ seq, ts, night, item?, step?, role, type, text, data, prevHash, hash }`, where `text` is the message of the human log line and `hash = sha256(prevHash + canonicalJSON(event without hash))`.
  - Types: `night.start`, `night.resume`, `process.stopped`, `step.start`, `step.done`, `handoff`, `tirion.session`, `proof.result`, `pr.opened`, `checks.result`, `gate.result`, `repair.requested`, `promotion.decision`, `pr.merged`, `item.done`, `heartbeat` (every 5 min), `untouched.reached`, `auto-restart`, `manual`, `report.sent`, `night.end`, and `note` for the log's own remarks, such as a line torn by a crash that was moved to `events.jsonl.torn`.
- `npm run verify-run -- runs/<night>` prints one line per check and exits 1 if any fails:
  - every line of `events.jsonl` parses, the chain is intact, `seq` has no holes and timestamps never go backwards;
  - the longest untouched span is at least 6 hours (`--untouched-hours`). A gap over 15 minutes (`--max-gap-minutes`) or a `manual` event ends a span;
  - added with the Gatekeeper: the promotion ledger passes `verifyChain`, and its length matches the count in the morning report;
  - added with the GitHub client (`--online`): every `pr.opened`/`pr.merged` exists on GitHub with the same head SHA, and every merged PR passes the provenance check.

## 10. Tirion integration
The night command, for Tirion 0.5.0:
```
TIRION_SETTINGS_PATH=<state>/tirion-night.toml TIRION_DISABLE_TELEMETRY=1 TIRION_DISABLE_TRACE_UPLOADS=1 \
tirion --prompt - --mode build --access workspace \
       --prompt-permission-mode fail-on-ask --shell-sandbox required \
       --allow-tool read_slice --allow-tool apply_patch --allow-tool grep --allow-tool glob --allow-tool list_dir \
       --no-memory-auto-save --no-subagents \
       --build-provider-profile google --build-base-model gemini-3.1-flash-lite \
       --max-model-requests 30 --timeout 840 \
       --format result-json --result-file <state>/tirion/<id>.json \
       [--resume <sessionId>]
```
- No shell, no network.
  - `--allow-tool` leaves Tirion only the tools that read, search and patch files. We leave the shell out on purpose: in our tests, Tirion's shell could read files outside the worktree, because `cat` counts as a read-only command and runs even under fail-on-ask.
  - The crew runs `npx tsc --noEmit` and the quick proof itself between turns, and sends the errors back with `--resume`.
  - There is no `--allow-network`. In our headless tests, `curl` to example.com and to registry.npmjs.org were both refused.
  - A blocked tool call doesn't end the run; it shows up as `tools.denials` in the result. The gate step treats that as a warning sign, together with `sandbox_degraded` and `approval_bypass`.
- Night settings file: the committed `config/tirion-night.toml` holds deny rules for `.env` and `~/.ssh`, requires the shell sandbox with credentials hidden from commands, and turns off the four upload switches and the two update switches. The launcher adds the stored key's `[provider_profiles.google.authentication.primary]` block to a local copy in `<state>`. Without that block Tirion can't find the key, and the credential name belongs to one machine, so it isn't committed.
- Profile: run through Omega's `createShellSubagentProfile` plus `LocalSandbox({ mode:"local", root: worktree, inheritEnv:false, secretEnv:[], extraWritablePaths:[TIRION_HOME] })` plus `CommandSubagentRunner`, or `SubagentSupervisor` with `FileSubagentSessionStore` (Omega cookbook, recipe 52). `secretEnv` is empty because Tirion reads the key from its own store, which the night settings file names. Add the SonarQube token only if MCP is ever used at night. The brief goes to stdin.
- Timeouts and retries: per session, `tirionTimeoutMin` (default 15); Tirion's own `--timeout 840` ends the turn first, with exit code 143. What we saw in testing:
  - On a provider 503 ("high demand"), Tirion keeps retrying by itself until `--timeout`. `--max-model-requests` doesn't count those retries, and each one counts against the free tier's daily request limit.
  - So on exit 143 with "while the provider was being retried" in the result's `error`, don't run the same model again straight away: switch to the next model on the fallback list.
  - Exit 1 means the key or model was refused, or an ask under fail-on-ask; read `error`.
  - On HTTP 429 (`RESOURCE_EXHAUSTED`), retry with backoff, but switch model if the daily limit is used up.
  - Exit code 75 seems to mean "provider connection lost".
- Brief rules (the Prover enforces them anyway):
  - change only the target file (plus the ratchet entry);
  - never add escape hatches;
  - prefer precise types and narrowing;
  - if a runtime change is truly needed, make it and say `RUNTIME_CHANGE: <why>`;
  - finish with a JSON summary.
- Optional: the SonarQube MCP server (`tirion mcp add sonarqube_ci ... --required`). Night runs would also have to name its tool in `--allow-tool`, which we haven't tested.

## 11. SonarQube integration
- Crew repo:
  - GitHub Actions runs the build, then Vitest with lcov, then the SonarQube scan, on `push` to `main` and on PRs;
  - `sonar.sources=src`, `sonar.tests=test`, `sonar.javascript.lcov.reportPaths=coverage/lcov.info`.
- Fork:
  - the same pattern, plus the jobs `strictly-ratchet` and `strictly-proof`;
  - turn off automatic analysis, because CI analysis is needed for coverage.
- Gate facts:
  - Sonar way conditions apply to new code: ratings A, hotspots reviewed, coverage at least 80%, duplication at most 3%;
  - coverage and duplication are ignored until a change has 20 new lines;
  - the gate is computed only after the second analysis;
  - PRs use only the new-code conditions.
  - We never split PRs to dodge the 20-line threshold.
- Reading: the Web API by default, which is deterministic. SonarQube's MCP server, through Omega's `McpHttpClient`, is optional.
- Issues found and fixed:
  - the crew repo's own PR analyses: Tirion fixes what SonarQube flags, and `npm run sonar-fixed` lists the closed issues for the README;
  - the target's open issues are queued as job `sonar` items.

## 12. Security
- Least-privilege tokens. Secrets live only in `.env` (gitignored) or the WSL environment. The logger redacts every secret value. `.env.example` is committed.
- Tirion's sandbox gets no secrets: Tirion reads the model key from its own credential store, and at night it has only the file tools (section 10). Builds, tests and proofs run with a scrubbed environment: PATH, HOME, `NODE_ENV=test`, `CI=1`.
- Scope: the Prover blocks edits to `package.json`, lockfiles, CI and config, so nothing can inject dependencies.
- Git: no force-pushes, nothing pushed to `main` directly, no PRs to the upstream project.
- The `STOP` file, the caps and the timeboxes (section 7.4).

## 13. Repo layout
```
strictly/
  README.md  LICENSE (MIT)  .env.example  .gitignore  package.json  tsconfig.json (strict)  vitest.config.ts
  eslint.config.js  sonar-project.properties  strictly.config.json  .github/workflows/ci.yml
  config/tirion-night.toml
  src/
    cli.ts  config.ts  types.ts
    util/{exec,retry,redact,hash,time}.ts
    log/{runlog,verify-run}.ts            ledger/ledger.ts
    git/worktree.ts  github/client.ts  sonar/client.ts
    survey/{strict-errors,shortcuts,import-graph,sonar-issues,surveyor}.ts
    plan/{planner,brief}.ts
    prove/{load-ts,scope,guard,strict-check,emit-proof,tier,prover}.ts
    migrate/{tirion,migrator,provenance}.ts
    gate/{gatekeeper,evidence-card,promotion}.ts
    crew/{roles,agents,item-workflow,shift,supervisor}.ts
    report/{facts,morning-report,dashboard}.ts
    tools/{plug-test,verify-pr,sonar-fixed}.ts
  test/   (unit tests, prover corpus, fake-tirion, mini-target)
  examples/plug-test-target/   (a tiny TS project with strict errors, for the plug test anyone can run)
  runs/   (committed night records)      state/ (gitignored)
  docs/   tirion-log.md  tool-feedback.md  tirion-cli-notes.md  omega-notes.md  sonar-notes.md  spike-results.md
```
The fork receives `.github/workflows/strictly-ci.yml`, `sonar-project.properties` and `strict-files.json` (which starts as `{"noImplicitAny": [], "strictNullChecks": []}`) in a set-up PR. Coverage tooling is added to the fork's `devDependencies` in that set-up PR only.

## 14. CLI and config
| Command | What it does |
|---|---|
| `npm run survey` | Prints the work queue: counts by job, flag, file and age |
| `npm run night` | Supervisor plus `strictly shift` for tonight |
| `strictly shift [--night D] [--local] [--max-items N] [--dry-run]` | The night shift. `--local` uses a local git remote and skips GitHub and SonarQube (used by the plug test). |
| `strictly prove --repo-dir P --base SHA --head SHA [--json out] [--quick]` | The Prover. CI runs it, the crew runs it between Tirion turns, and anyone can run it to check a PR. |
| `strictly ratchet-check --repo-dir P` | Every file in `strict-files.json` must be strict-clean (a fork CI job) |
| `npm run plug-test [-- --fake-tirion]` | A kill -9 drill on `examples/plug-test-target` that anyone can run. It reports SKIPPED if Tirion is missing, never PASS. `--fake-tirion` is for CI and is labelled as such. |
| `npm run verify-run -- runs/<night> [--online]` | Checks the run record (section 9) |
| `npx strictly verify-pr <n>` | Clones the fork at the PR's base and head, re-runs the proof and prints the tier |
| `npm run report -- --night D` / `npm run dashboard -- --night D [--replay N]` | Morning report / dashboard. Replay mode shows the banner "Replay of the real log xN". |
| `npm run sonar-fixed` | Lists SonarQube issues closed in the crew repo, for the README |
| `strictly fix <path> [--job J] [--flag F] [--no-pr]` | One item through survey, brief, Tirion and proof, without a PR. Used for debugging and for measuring how much work a flag finds. |
| `strictly show-proof --pr <n>` | The split-screen "0 bytes changed" view for one PR, rendered from a fresh proof |
| `strictly summary --night D` | A one-screen card of the night's real numbers, read from the ledger |

`strictly.config.json`:
- `target`: `repoDir`, `githubRepo`, `baseBranch`, `buildTsconfig`, `testCommand`.
- `jobs`: `shortcut`, `ratchet`, `sonar` (with `rules`: the SonarQube rule keys the crew may fix), `types` (off by default).
- `git`: `authorName` (default "Strictly crew"), `authorEmail` (the account's GitHub noreply address).
- `ratchet.flags`: the strict flags the campaign turns on, in order (default `noImplicitAny`, `strictNullChecks`). Fixed before the first night and never changed during a run.
- `limits`: `nightHours`, `untouchedHours`, `maxItemsPerNight`, `maxAttemptsPerItem`, `maxRepairRounds`, `tirionTimeoutMin`, `itemTimeboxMin`, `gateTimeoutMin`, `maxMergesPerNight`, `maxModelRequestsPerNight`, `paceSecondsBetweenItems`.
- `sonar`: `host`, `organization`, `projectKeyTarget`, `projectKeyCrew`.
- `tiers`: `maxPlainCastsForTierA`.
- `gate`: `requiredChecks` (the check names to wait for on the head SHA: `build-test`, `strictly-ratchet`, `strictly-proof` and the SonarQube check's exact name, as it appears on the fork's PRs).

Environment variables (`.env`): `GITHUB_TOKEN`, `SONAR_TOKEN`, `GEMINI_API_KEY`, `CREW_MODEL`, `OMEGA_TELEMETRY=0`, `OMEGA_NO_UPDATE_CHECK=1`.

## 15. Technical acceptance criteria
1. The corpus passes: `strictly prove` returns the expected tier for every fixture (at least 25), in CI.
2. Real yield: on a real item, Tirion's change is proved, a PR is opened with the evidence card, checks are read on the exact head SHA, and Tier A merges only after the SonarQube gate passes and the kernel promotes.
3. Repair loop: a failed SonarQube condition produces a repair round in the same Tirion session, then a re-proof, then a re-gate.
4. Plug test: `npm run plug-test` kills the shift in the middle of a Tirion session and restarts it, and it reports `picked up again from step 3 of 6`, 0 finished steps repeated and 0 duplicate effects. It reports SKIPPED without Tirion.
5. The run record: `verify-run` passes for the submitted night, with at least 6 hours untouched, an intact chain and every PR provenance-checked.
6. Gate on main: the crew repo's `main` passes the SonarQube gate with at least 80% coverage, after at least 2 analyses.
7. No secrets in the repo, the logs or the history. Tirion never blocks on a prompt.
