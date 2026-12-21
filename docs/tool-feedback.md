# Tool feedback

## Tirion
- Headless turns with `--prompt-permission-mode fail-on-ask` and `--access workspace` can patch existing files without approval, but creating a new file inside the workspace asks, which ends the run. The error message names the exact `Edit(...)` allow rules to add, which made it quick to fix with a settings file.
- When Gemini stops an answer (here, asked to write out the full MIT licence), the run fails with "the provider stopped the answer" and no reason. Passing the provider's finish reason through would save a guess.
- With a small model, a long single-file task came back as placeholder bodies while the final message said the work was done. Splitting it into steps of about a hundred lines fixed it. A warning when a patch adds comments such as "implementation goes here" would catch this early.

## Omega
- The type definitions carry the behaviour in their comments: claim leases, replay rules, what the runner journal does with a started step. The Omega check was written from them without guessing.
- When a tool step that is not marked idempotent is interrupted, the resume refuses to run it again, which is the right call. The message names the internal node id (`tool-node-<hash>`) rather than the step id, so it takes a lookup to see which step it was.
- The durable epoch's claim message gives the time the lease ends and says to reconcile the started record. Pointing to `takeOverStepIds` in that message would make the recovery path obvious.
- `verifyChain` on the promotion ledger cannot see a removed last entry; the docs say so. An optional length or head-hash anchor would close that gap.
