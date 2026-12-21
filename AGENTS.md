# Strictly

## What we are building
Strictly is an overnight crew of AI agents, running on Future AGI Omega, that pays down a TypeScript repository's type debt:
- job `shortcut`: remove `any`, `@ts-ignore` and needless casts, newest first;
- job `ratchet`: turn strict checks back on, one file at a time, with the allowlist `strict-files.json`;
- job `sonar`: fix SonarQube's open issues on the target.

Tirion writes every code change. Omega runs the crew. Nothing merges until SonarQube passes it.

Every change is proved. We compile the whole target project before and after the change. If the compiled JavaScript and the `.d.ts` files are byte-for-byte identical after normalisation, the change cannot alter behaviour (Tier A, may merge on its own). Otherwise a human decides (Tier B).

The full spec is in `docs/architecture.md`. Read the sections a task names before you plan.

## The crew
Each role hands off to the next, and every handoff is logged.

| Role | What it does |
|---|---|
| Surveyor | Finds the work |
| Planner | Orders it and writes a brief |
| Migrator | Is Tirion, run headless by Omega; the only role that edits code |
| Prover | Runs scope, guard, strict check and emit proof, then sets the tier |
| Gatekeeper | Opens the PR, waits for CI and SonarQube on the exact head SHA, turns failures into repair turns, and asks Omega's promotion kernel whether to merge |
| Reviewer | An adversarial LLM check on Tier B changes |
| Reporter | Writes the morning report from the ledger |

Each item goes through six saved steps: survey, brief, fix, prove, gate, promote.

## Constraints
- Omega packages:
  - use `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` and the CLI `@future-agi/omega`;
  - never install anything from the `@omega/*` npm scope. Omega's docs import `@omega/core`; rewrite those imports to `@future-agi/omega-core`;
  - don't guess Omega APIs. Check the installed type definitions in `node_modules/@future-agi/*` and `docs/omega-notes.md` first.
- Runtime: Node 22.18 or later, TypeScript, ESM, on WSL2 Ubuntu. Our own `tsconfig.json` is `strict: true`. No `any`, no `@ts-ignore` and no non-null `!` in our code.
- Code enforces, LLMs explain. Guards, tiers, gates, merges and the untouched clock are deterministic code, or Omega's `decidePromotion` over receipts. Never an LLM verdict.
- Unattended: nothing may ever wait for a human. No stdin prompts. Tirion always runs with `--prompt-permission-mode fail-on-ask`.
- Idempotent: after a crash, the step that was in flight re-runs, so every step must be safe to repeat.
  - Side effects (push, PR, label, comment, merge, issue) go through the effects journal: an intent row, then a done row, keyed `<night>:<item>:<effect>[:<round>]`.
  - Always look an object up before creating it.
  - Branch names are deterministic: `strictly/<night>/<job>/<path-slug>`.
- SonarQube:
  - never change or weaken the quality gate or the profile;
  - never exclude files to game metrics;
  - never split PRs to dodge the 20-line coverage threshold;
  - an unknown gate status counts as a failure.
- Secrets:
  - nothing secret in code, logs, commits, fixtures or test snapshots;
  - config comes from `.env` (gitignored) and `strictly.config.json`;
  - the logger redacts every secret value;
  - builds, tests and proofs run with a scrubbed environment.
- Scope of night changes: Tirion may change only the target file, plus `strict-files.json` for the ratchet job, plus test files in coverage-repair rounds. Never `package.json`, lockfiles, configs or CI.
- Logs, in `runs/<YYYY-MM-DD>/`:
  - `night-shift.log` is human-readable and uses these phrases from the hackathon's sample log exactly: `process stopped`, `picked up again from step N of M`, `quality gate: PASSED|FAILED`, `morning report sent`;
  - `events.jsonl` is hash-chained: `hash = sha256(prevHash + canonicalJSON(event))`;
  - a heartbeat every 5 minutes;
  - `OMEGA_TRACE_FILE`.
- Telemetry off: `OMEGA_TELEMETRY=0`, `OMEGA_NO_UPDATE_CHECK=1`.
- Quality:
  - this repo must pass SonarQube's Sonar way gate on `main`, with at least 80% coverage on new code;
  - Vitest with `@vitest/coverage-v8` (lcov);
  - unit-test every module, with mocks for GitHub, SonarQube and Tirion;
  - small, typed functions;
  - fix every issue SonarQube reports on your PR before merging.

## Coding standards
- Errors: use typed result objects for expected failures (`{ ok: false, reason }`); throw only for programmer errors.
- Child processes: use `execFile` or `spawn` with an argument array, never a shell string, and always with a timeout.
- HTTP: `fetch` with a timeout, bounded retries with backoff, and respect for `retry-after`. Never put a token in an error message.
- Time: ISO in JSON; `YYYY-MM-DD HH:mm:ss IST` in the human log.
- Changes: work incrementally, one module per session. Don't rewrite modules that already work. Plan first, then build.

## Style
Write code, comments, docs and commit messages the way a careful maintainer would.
- Comment only where the reason isn't obvious from the code. No comments that narrate each step.
- No emoji, banner comments or decorative headings.
- Plain ASCII punctuation in code, logs and docs: `->`, `>=` and `...`, not arrows, special symbols or typographic dashes.
- No dates, "last updated" lines or tool stamps in code and docs. Run logs and ledger rows keep their timestamps, and the crew's commits keep the `Tirion-Session:` trailer: those are data.
- Commit messages: a short imperative subject line, and a body only when it adds something.
- Keep docs plain: short sentences, short lists, little bold.

## Definition of done (every session)
In the session:
1. The code is complete and working, with tests. No placeholders, no empty bodies.
2. `npm run build`, `npm test` and `npm run lint` pass, and coverage stays at 80% or more. In a headless turn the operator runs them after the turn and sends any failure back to the same session.
3. No secrets in the diff. New steps have log lines.
4. Only the files the task names change. If you notice anything about Tirion or Omega worth reporting (bugs, missing docs, gotchas), say it in your final reply.

After the session, done by the operator, who is the only one who sees the session ID and the PR number:
5. The commit carries a `Tirion-Session:` trailer, the PR is opened, and the SonarQube check on it passes. Any SonarQube issue on the PR goes back to the same session.
6. The session's row goes into `docs/tirion-log.md`: the part, the sessions, the PR, what was built and the problems hit.
7. Tool feedback goes into `docs/tool-feedback.md`.
