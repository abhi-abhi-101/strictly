# Yield check: how many fixes prove safe

Before the crew runs a night on the target, Tirion fixes a fixed sample of files and the Prover judges each fix. The check answers two questions. Does the Prover tell safe fixes from unsafe ones? And how many fixes reach tier A, the only tier that may merge without a person?

## Decision

Go ahead as planned. With the brief and the repair prompts described below, 4 of the 10 sample files reached tier A and 5 more reached tier B. The Prover blocked the last one. The bar for going ahead was 4 tier A fixes out of 10.

The result holds on files the recipes were not written from. On the next five files in the same order, 3 reached tier A and 1 reached tier B. The fifth made no change, because its first turn spent all of its requests reading.

`strictNullChecks` stays, after `noImplicitAny`, as a flag for review only. On its first three files, two fixes reached tier B and none reached tier A: these fixes add runtime checks, and a person should look at those.

The first pass, with a plain brief, gave 1 tier A. Two changes made the difference, and both are now part of the crew's design:

- the brief says how to fix each kind of compiler error, not only what is forbidden;
- a repair prompt names the exact lines the Prover objected to: the lines that added `any` or a cast, the change in the compiled JavaScript, and the compiler errors that are left.

## The sample

The target is the swagger fork at its default branch, with an empty `strict-files.json` added in one detached commit. That commit is the base for every item. The flag is `noImplicitAny`.

The selection rule was fixed before any run. Take the files with 1 to 15 errors under `noImplicitAny`, in the order `sort -rn` gives on the per-file error counts (most errors first, ties by path in reverse order), and keep the first ten. Two files had more than 15 errors and were left out: `lib/services/schema-object-factory.ts` (24) and `lib/plugin/visitors/model-class.visitor.ts` (17).

The plan asked for a mix of 4 `noImplicitAny`, 3 `strictNullChecks`, 2 shortcut and 1 sonar items. The shortcut and sonar items need the Surveyor, which is not built yet, and SonarQube is not connected yet. `strictNullChecks` got its own small batch, below.

## How each item ran

1. A new worktree at the base.
2. One headless Tirion turn with file tools only (read, search, patch, and no shell), allowed to edit two paths: the target file and `strict-files.json`.
3. The operator committed the worktree and ran `strictly prove` against the base: scope, guard, strict check, build, and the emitted JavaScript and declarations. The exit code gave the tier.
4. Repair turns in the same Tirion session, each followed by a new proof.

The first pass used `gemini-3.1-flash-lite` and the plain brief: the error list and the rules. A BLOCKED proof got one repair turn, carrying the Prover's findings and the compiler errors.

The second pass used `gemini-3.5-flash-lite` and a brief with a fix recipe for each error code. An item got up to two repair turns when its proof was BLOCKED, or tier B for a reason a repair can remove: changed JavaScript, too many casts, or a non-null assertion. A tier B caused only by changed declarations was not repaired. For `noImplicitAny`, making an exported value's inferred `any` precise changes its declaration on purpose.

Both passes used the same base, the same ten files and the same build of the Prover. They also differ in the model, so not all of the gain comes from the brief. The held-out batch below runs the second pass's setup on files the recipes were not written from.

## Results

### First pass: plain brief, gemini-3.1-flash-lite

| # | File | Errors | Tier after each turn | Final | Reasons | Requests | Tirion session |
|---|---|---|---|---|---|---|---|
| 1 | `lib/type-helpers/mapped-types.utils.ts` | 5 (TS7053 x5) | BLOCKED, BLOCKED | BLOCKED | guard blocked | 8 | sess_08968fa6c1212109 |
| 2 | `lib/swagger-explorer.ts` | 4 (TS7053 x2, TS7023 x1, TS7024 x1) | BLOCKED, BLOCKED | BLOCKED | guard blocked; strict errors left | 10 | sess_d0bec5f145ba8944 |
| 3 | `lib/type-helpers/deep-partial-type.helper.ts` | 3 (TS7053 x3) | BLOCKED, BLOCKED | BLOCKED | guard blocked; strict errors left | 14 | sess_251bc2b56d7561d6 |
| 4 | `lib/services/model-properties-accessor.ts` | 3 (TS7053 x3) | BLOCKED, BLOCKED | BLOCKED | guard blocked | 9 | sess_48486f6f3712f99c |
| 5 | `lib/plugin/utils/plugin-utils.ts` | 3 (TS7034 x1, TS7005 x2) | A | A | none | 8 | sess_97898eaef11aa8bf |
| 6 | `lib/plugin/utils/ast-utils.ts` | 3 (TS7034 x1, TS7005 x1, TS7010 x1) | B | B | JavaScript output changed; declaration output changed | 9 | sess_307eca28c53e8b72 |
| 7 | `lib/explorers/api-response.explorer.ts` | 3 (TS7053 x3) | BLOCKED, BLOCKED | BLOCKED | guard blocked; strict errors left; build broken | 12 | sess_6034309ddaf7f676 |
| 8 | `lib/document-builder.ts` | 3 (TS7053 x3) | NOCHANGE | NOCHANGE |  | 10 | sess_bb65fca4b70645ee |
| 9 | `lib/utils/enum.utils.ts` | 2 (TS7015 x1, TS7053 x1) | BLOCKED, BLOCKED | BLOCKED | strict errors left; build broken | 9 | sess_cafeca51931560d6 |
| 10 | `lib/type-helpers/pick-type.helper.ts` | 2 (TS7053 x2) | BLOCKED, B | B | JavaScript output changed | 9 | sess_5e58514520a192e9 |

Totals: 1 A, 2 B, 6 BLOCKED, and 1 item with no change; 98 model requests, 9.8 per item.

### Second pass: recipes and line-exact repairs, gemini-3.5-flash-lite

| # | File | Errors | Tier after each turn | Final | Reasons | Requests | Tirion session |
|---|---|---|---|---|---|---|---|
| 1 | `lib/type-helpers/mapped-types.utils.ts` | 5 (TS7053 x5) | B | B | guard caps the tier at B | 10 | sess_fb6dc28947de710c |
| 2 | `lib/swagger-explorer.ts` | 4 (TS7053 x2, TS7023 x1, TS7024 x1) | BLOCKED, A | A | none | 16 | sess_7e190034b113f7d0 |
| 3 | `lib/type-helpers/deep-partial-type.helper.ts` | 3 (TS7053 x3) | BLOCKED, A | A | none | 10 | sess_14d71671fee6cddc |
| 4 | `lib/services/model-properties-accessor.ts` | 3 (TS7053 x3) | BLOCKED, BLOCKED, BLOCKED | BLOCKED | strict errors left; build broken | 18 | sess_0327754f6b2faa85 |
| 5 | `lib/plugin/utils/plugin-utils.ts` | 3 (TS7034 x1, TS7005 x2) | BLOCKED, A | A | none | 10 | sess_8f5cb6300d8e824f |
| 6 | `lib/plugin/utils/ast-utils.ts` | 3 (TS7034 x1, TS7005 x1, TS7010 x1) | BLOCKED, B | B | declaration output changed | 14 | sess_aa691ae5cb0f8957 |
| 7 | `lib/explorers/api-response.explorer.ts` | 3 (TS7053 x3) | BLOCKED, BLOCKED, B | B | JavaScript output changed | 21 | sess_dda76ba3074e5543 |
| 8 | `lib/document-builder.ts` | 3 (TS7053 x3) | BLOCKED, B | B | guard caps the tier at B | 12 | sess_d0da2b8b84f1b387 |
| 9 | `lib/utils/enum.utils.ts` | 2 (TS7015 x1, TS7053 x1) | BLOCKED, B | B | declaration output changed; guard caps the tier at B | 12 | sess_85e48e92457ca8ef |
| 10 | `lib/type-helpers/pick-type.helper.ts` | 2 (TS7053 x2) | B, A | A | none | 11 | sess_79144d9100bfef73 |

Totals: 4 A, 5 B, 1 BLOCKED; 134 model requests, 13.4 per item.

### Held-out files: the next five in the same order

| # | File | Errors | Tier after each turn | Final | Reasons | Requests | Tirion session |
|---|---|---|---|---|---|---|---|
| 1 | `lib/type-helpers/partial-type.helper.ts` | 2 (TS7053 x2) | BLOCKED, A | A | none | 13 | sess_3c945791b7b9d721 |
| 2 | `lib/type-helpers/omit-type.helper.ts` | 2 (TS7053 x2) | B, B | B | guard caps the tier at B | 11 | sess_56276a28cddc7a0b |
| 3 | `lib/swagger-module.ts` | 2 (TS7053 x1, TS7006 x1) | NOCHANGE | NOCHANGE |  | 10 | sess_e67936f6f9abacfb |
| 4 | `lib/plugin/visitors/controller-class.visitor.ts` | 2 (TS7034 x1, TS7005 x1) | A | A | none | 11 | sess_33bca2d437ff810a |
| 5 | `lib/explorers/api-operation.explorer.ts` | 2 (TS7053 x2) | BLOCKED, A | A | none | 14 | sess_377c0391509ed664 |

Totals: 3 A, 1 B, and 1 item with no change, whose first turn spent all of its 10 requests reading; 59 model requests.

### strictNullChecks: the first three files under the same rule

| # | File | Errors | Tier after each turn | Final | Reasons | Requests | Tirion session |
|---|---|---|---|---|---|---|---|
| 1 | `lib/plugin/visitors/abstract.visitor.ts` | 11 (TS18048 x11) | B | B | JavaScript output changed | 4 | sess_91a7bdf0dd956c7e |
| 2 | `lib/document-builder.ts` | 10 (TS2537 x1, TS2532 x4, TS2345 x1, TS2783 x4) | BLOCKED, B | B | JavaScript output changed | 16 | sess_c2029d3c1983fac4 |
| 3 | `lib/plugin/utils/type-reference-to-identifier.util.ts` | 9 (TS2538 x2, TS2345 x6, TS18048 x1) | BLOCKED, BLOCKED, BLOCKED | BLOCKED | strict errors left | 21 | sess_54a0597f01656ceb |

Totals: 0 A, 2 B, 1 BLOCKED (9 errors down to 1 in three turns); 41 model requests. Both tier B fixes add runtime checks. One also deletes an object key that the compiler reports as always overwritten. That holds for typed callers, but a caller in plain JavaScript could notice the difference, which is why fixes like these go to a person.

## What the runs showed

1. The Prover stopped every unsafe fix. In the first pass six items ended BLOCKED: five fixes added explicit `any`, which the guard refuses, and four still had errors under the flag (several had both problems). In the second pass, one repair rewrote a lookup and dropped a `hasOwnProperty` check. The build broke, and the Prover blocked it.
2. Tier A needs identical JavaScript and identical declarations. When a fix makes an exported value's inferred `any` precise, the declaration files change, and the fix lands in tier B by design (`ast-utils.ts`, `enum.utils.ts`).
3. The cast limit decides some files. `mapped-types.utils.ts` reads the same untyped key in five places, so its clean fix needs five casts, two more than tier A allows. It is tier B.
4. Tier A does not mean perfect. One tier A fix declared a type alias it never uses. That changes nothing at runtime, and the SonarQube gate and the review step see it in the pull request.
5. The model tends to tidy lines that have no error. In `plugin-utils.ts` it replaced existing `any` casts next to the flagged lines; the first attempt broke the build, and the repair got it right. The crew's brief will say to touch only the flagged lines and the declarations they need.
6. The first turn rarely lands. In the second pass no item reached tier A on its first turn; the repairs did the work. The night crew needs the repair loop, not just one turn per item.
7. A turn can run out of requests before it edits anything. Two first turns, one in the first pass and one in the held-out batch, spent all of their 10 requests on reading and searching. The crew will give a first turn 15 requests, and treat a turn with no change as failed, with one retry that asks for the patch.

## Budget

The second pass, the held-out batch and the `strictNullChecks` batch together used 234 model requests for 18 items: 13 per item including repairs, and about 15.6 per item that reached tier A or B. Input was 3.8 million tokens, 78 percent of them served from the cache, and output was 29 thousand tokens. The model worked for about 9 minutes in all; with the proofs and pauses, an item took about 2 minutes.

The free tier allows 500 requests a day for each of the two lite models. After Tuesday's practice run and fixes, about 700 requests are left for the night: 40 items at about 15 requests each, with room for SonarQube repair rounds. The night settings follow from that: `gemini-3.5-flash-lite` first, then `gemini-3.1-flash-lite`; at most 700 model requests and 40 items; 60 seconds between items; two repair rounds.

## Changes to the crew

These go into the next builds.

- Surveyor: record the error codes for each file, and rank ratchet items by how fixable they are: files with only annotation errors first, then files with at most three index-access errors, then the rest.
- Planner: put a fix recipe for each error code in every ratchet brief, and say to touch only the flagged lines.
- Migrator: up to two repair rounds for BLOCKED items and for tier B items with a cause a repair can remove. Repair prompts carry the exact lines, the JavaScript diff and the compiler errors. For the exact lines, the guard gains a function that reports the line of each escape hatch.
- Prover: no change. In all four batches it blocked every fix that broke the build, left errors or added an escape hatch, and every fix that changed runtime code went to tier B for a person.
