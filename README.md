# Strictly

Strictly is an overnight crew that makes a TypeScript codebase stricter while nobody is at the keyboard.

Each night it takes files that fail a stricter compiler flag (`noImplicitAny`, `strictNullChecks`) or that hide type errors behind escape hatches (`any`, `@ts-ignore`, casts). Tirion fixes them one file at a time. The crew then proves that each fix leaves the compiled JavaScript unchanged, and merges only what it can prove and what the target's own CI and SonarQube agree with. Everything else goes to a person with the evidence attached, and a morning report says what happened and why.

The crew runs on Future AGI's Omega: durable workflows that survive a pulled plug, and the promotion kernel with its hash-chained ledger. Tirion is the only thing that writes code, both in the target repository at night and in this repository: all of Strictly's code was written in headless Tirion sessions, listed one by one in [docs/tirion-log.md](docs/tirion-log.md).

## What a night looks like

### The official run

The crew ran against [our fork of nestjs/swagger](https://github.com/abhi-abhi-101/swagger) for 7.9 hours, all of them in a row without a person, as `verify-run` shows in [runs/2026-12-22/verify-run.txt](runs/2026-12-22/verify-run.txt). It worked through a queue of 40 items and set 85 more aside for later nights.

| Outcome | Items |
| --- | --- |
| Merged on their own (tier A) | 10 |
| Waiting for a person: tier B | 17 |
| Waiting for a person: tier A with no SonarQube result | 5 |
| Issues opened (blocked) | 5 |
| Ended in an error | 3 |
| Skipped when a limit was reached | 0 |

It used 511 model requests, 510 for the fixes and one for the report. Two things outside the crew went wrong. SonarQube Cloud had an incident that stopped its pull request analysis for most of the first three hours, so five tier A changes that passed everything else had no quality gate and were left for a person instead of being merged. Three items stopped when the network to GitHub dropped (one DNS failure and two SSH timeouts); the crew logged each one and went on to the next item. The guard also blocked two fixes that added new `any` types ([issue #21](https://github.com/abhi-abhi-101/swagger/issues/21) and [issue #40](https://github.com/abhi-abhi-101/swagger/issues/40)). The morning report is [issue #42](https://github.com/abhi-abhi-101/swagger/issues/42) in the fork, and every event is in [runs/2026-12-22/](runs/2026-12-22/).

### The practice night

A short practice night against [our fork of nestjs/swagger](https://github.com/abhi-abhi-101/swagger) surveyed 126 work items and took the first two:

- `lib/plugin/merge-options.ts`: Tirion typed one callback parameter in a single turn of 3 model requests. The compiled JavaScript and the declarations came out identical (tier A), the fork's CI proved the claim again, SonarQube's quality gate passed, the Omega kernel said promote, and the crew merged [pull request #4](https://github.com/abhi-abhi-101/swagger/pull/4).
- `lib/extra/swagger-shim.ts`: Tirion's first try made the error go away with an explicit `any`, and the guard blocked it. The repair turn wrote `unknown[]` instead. That changes a public declaration, so the change is tier B, and [pull request #3](https://github.com/abhi-abhi-101/swagger/pull/3) went to a person with the declaration diff in its description.

The whole night took six minutes and 13 model requests, 12 for the fixes and one for the report, and the morning report listed both outcomes.

## How it works

Once a night, before the first item, the Surveyor compiles the target with each stricter flag at the current `main` and counts the errors per file, finds escape hatches and their age from `git blame`, and reads open SonarQube issues. Test files, generated files, files that are already strict and files whose crew pull request from an earlier night still waits for a person are left out. The Planner sets aside items that failed on two earlier nights and orders the rest with fixed rules: the lanes interleaved by weight, leaf files and the most fixable errors first.

Then every work item goes through six steps. Omega saves a checkpoint after each one, so a crash or a pulled plug resumes at the step that was in flight.

| Step | Role | What happens |
| --- | --- | --- |
| 1. survey | Surveyor | Checks a ratchet or shortcut item again at the current `main` and drops it if nothing is left to fix. |
| 2. brief | Planner | Writes a brief from the compiler's diagnostics, with a fix recipe for the common TypeScript error codes. |
| 3. fix | Migrator (Tirion) | One headless Tirion session per item, and a new one only when the crew moves on to another model. Tirion may edit only the item's file and, for a ratchet item, the ratchet list; every other tracked file, the CI folder and secret paths are denied. Its tools are reading, searching and patching files, with no shell, and any question to a person ends the turn. After each turn the Prover's checks run, and if they fail, the findings go back to the same Tirion session, up to two repair rounds. |
| 4. prove | Prover | Builds base and head and compares them: nothing but the item's file and the ratchet list changed, the file passes the flag, no new escape hatch, and the compiled JavaScript and declarations are identical or not. This proof of the final change sets the tier. |
| 5. gate | Gatekeeper | Pushes a branch, opens a pull request with the evidence card, and waits for the checks on the exact head commit. A failed SonarQube quality gate with new issues in the item's file goes back to Tirion as a repair brief. |
| 6. promote | Gatekeeper and the Omega kernel | Merges, hands the change to a person, or opens an issue. |

Tiers:

- **A**: the compiled JavaScript and the declarations are identical and the guard is clean. Only tier A can merge on its own.
- **B**: the declarations or the JavaScript changed, or the fix needed a non-null assertion, a double cast, a definite assignment assertion on a property without a decorator, or more than three new casts. A person reviews it.
- **C**: Tirion made no change.
- **BLOCKED**: the build broke, errors remain, a file outside the item changed, or the fix added `any`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `eslint-disable` or `NOSONAR`. The crew opens an issue.

### What has to hold before a merge

1. The local proof says tier A.
2. The target's CI passes on the pull request head: build, unit and end-to-end tests, the ratchet check (every file in `strict-files.json` stays clean), and `strictly-proof`, which builds this tool at a pinned commit and proves the claimed tier again, independently of the crew.
3. SonarQube's quality gate passes on the pull request.
4. Omega's promotion kernel says promote, from two ground-truth receipts: the CI run on the head (an execution verifier, which passes only when `strictly-proof` and every other required check passed) and the SonarQube gate (a static analysis verifier).
5. The head commit holds exactly the tree Tirion left, so nothing but Tirion touched the code.
6. The night's merge cap is not reached.

A missing or unknown result counts as a failure, so the crew fails closed: when in doubt, a person decides.

### The morning report

At the end of the night the Reporter writes `runs/<night>/report.md` from the night's facts and posts it as an issue in the target repository: what merged, what waits for a person and why, what could not be done safely, which fixes tried to cheat, what SonarQube sent back, what went wrong, and the numbers. An optional Reporter agent writes the paragraph under the headline. Its numbers must be digits that appear in the facts, a short list of filler words is refused, and after two failed tries a fixed template is used instead. The report says which of the two it got.

## How we use Omega

- **Item workflows.** Each work item is a `defineWorkflow` with six tool steps, run by `AgentWorkflowRunner`. A checkpoint is saved after every step; on restart the runner resumes from it, and steps with side effects are marked idempotent and look up their earlier result before doing anything again.
- **Durable night epochs.** A night runs as two `runOmegaDurableTaskEpoch` epochs (plan the queue, then work the items) with a SQLite journal. The supervisor restarts a crashed shift; the new shift checks that the process holding the night's lock is gone and takes over the step that was in flight with `takeOverStepIds`.
- **Tirion as a subagent.** Every Tirion turn runs through `CommandSubagentRunner` in a `LocalSandbox` that does not inherit the environment, so the GitHub and SonarQube tokens never reach it.
- **The promotion kernel.** `createGroundTruthReceipt`, `createGroundTruthContract` and `decidePromotion` decide every pull request, and `createPromotionLedger` keeps each decision in a hash-chained ledger whose chain the morning report checks.

`npm run plug-test -- --fake-tirion` kills a night halfway on a small example target, starts it again and checks seven things, among them that the item was picked up at the step it stopped in and that no finished step ran twice. [spikes/omega-check.ts](spikes/omega-check.ts) and [docs/omega-notes.md](docs/omega-notes.md) show the Omega behaviour the crew relies on.

## How we use Tirion

- **At night**, Tirion is the Migrator. Each item gets its own settings file that allows edits to the item's file and, for a ratchet item, the ratchet list, a brief written from the compiler's diagnostics, and up to two repair turns in the same session with the Prover's exact findings. The crew keeps a pool of models: it waits out a per-minute rate limit, rests a model that answers "high demand" and moves on to the next one, and stops the night when every model has used its daily quota.
- **For the morning report**, the Reporter agent is a Tirion turn that may read files but not change any.
- **To build Strictly**, more than 120 headless Tirion sessions wrote the source, the tests and the config. The operator wrote the briefs, ran the build, type checks, lint and tests after each turn, reviewed the diffs and committed. Its own changes to the code were mechanical, such as removing stray whitespace, deleting broken output, putting files back or renaming a file, and the log notes them. Every commit Tirion wrote names its sessions in a `Tirion-Session:` trailer, and [docs/tirion-log.md](docs/tirion-log.md) lists each session with what it built and what went wrong.

## How we use SonarQube

- The quality gate on each crew pull request is one of the locks above. The gate is SonarQube's default "Sonar way"; we never changed it.
- A failed gate with new issues in the item's file becomes a repair brief: the failing conditions and those issues go back to the same Tirion session, at most twice. A gate that fails for another reason, such as coverage, sends the change to a person.
- A SonarQube lane can turn open issues of chosen rules into work items. None of the swagger fork's open issues match the default rules, so `strictly.config.json` leaves the rule list empty and the lane does nothing there.
- This repository is analysed in CI as well, with test coverage.

## Run it

You need Node 22.18 or newer, Tirion installed and signed in to a model provider, a GitHub token for the target repository (contents, pull requests, issues and checks), a SonarQube Cloud token if the gate should count, and a target repository with the Strictly CI workflow and Issues switched on.

```sh
npm ci
npm run build
npm test
```

| Command | What it does |
| --- | --- |
| `node dist/cli.js survey` | Counts the work items in the target and lists the first 20, without changing anything |
| `node dist/cli.js fix <path>` | Runs one item end to end in a local worktree, without a pull request |
| `node dist/cli.js prove --repo-dir <dir> --base <sha> --head <sha>` | Proves a change and prints its tier |
| `node dist/cli.js shift --dry-run` | Shows tonight's queue without the history of earlier nights |
| `node dist/cli.js shift --local` | Runs a night against a local clone, keeping pull requests and issues in a file |
| `npm run night` | Runs the real night under the supervisor |
| `npm run report -- --night <night>` | Writes the morning report for a night again |
| `npm run verify-run -- runs/<night>` | Checks a run log |
| `npm run plug-test -- --fake-tirion` | Kills a night halfway and checks that it recovers |

The target, the flags, the limits and the models are set in `strictly.config.json`. [docs/night-ops.md](docs/night-ops.md) is the checklist for starting, watching and stopping a night.

## Check our claims

- Every event of a night is in `runs/<night>/events.jsonl`, each line chained to the one before by its hash. `npm run verify-run -- runs/<night>` checks the chain, the order, the times and the longest stretch without a person.
- Every crew pull request says how to repeat its proof: `strictly prove --repo-dir . --base <sha> --head <sha> --tsconfig tsconfig.build.json`. The fork's `strictly-proof` check does exactly that on every crew pull request.
- Every commit written by Tirion, here and in the fork, carries a `Tirion-Session:` trailer: `git log --format='%h %s%n%(trailers:key=Tirion-Session)'`.
- `npm run plug-test -- --fake-tirion` runs the pull-the-plug test on your machine without a model.

## Limitations

- The crew works on `noImplicitAny`, `strictNullChecks` and escape hatches, one file per item, one item at a time.
- On free model quotas a night has room for about 700 model requests across two models, and "high demand" spells from the provider slow turns down.
- The gate reads SonarQube's result once, as soon as the target's CI has finished. A late or missing analysis sends the change to a person even when everything else passed, which held back five tier A changes in the official run.
- Git reaches GitHub over SSH, and a fetch or push that fails ends the item with an error. The crew does not retry it that night.
- Tier B, C and BLOCKED always need a person. The design had a Reviewer agent that would comment on tier B changes and a dashboard; neither was built. The Planner orders the queue by fixed rules; the check for an agent's proposed order exists, but no agent is wired to it.
- `verify-run` checks the run log. The promotion ledger cannot show that its last entry was removed, so the morning report records the number of decisions and the hash of the last one.

## Tools used

- **Tirion** wrote all of the product code and is the crew's only code writer.
- **Omega** (`@future-agi/omega-core`) is the runtime for the workflows, the night epochs, the Tirion subagent runs and the promotion kernel.
- **SonarQube Cloud** analyses both repositories and gates every crew pull request.
- **GitHub Actions** runs the CI here and in the target fork.
- **Claude Code** was the operator: it planned the work, wrote the briefs, ran Tirion and the checks, reviewed every diff and wrote the documentation. It wrote no product code.

## Licence

MIT. The example target is a fork of [nestjs/swagger](https://github.com/nestjs/swagger), which is MIT licensed.
