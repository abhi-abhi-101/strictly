# Tool feedback

## Tirion
- Headless turns with `--prompt-permission-mode fail-on-ask` and `--access workspace` can patch existing files without approval, but creating a new file inside the workspace asks, which ends the run. The error message names the exact `Edit(...)` allow rules to add, which made it quick to fix with a settings file.
- When Gemini stops an answer (here, asked to write out the full MIT licence), the run fails with "the provider stopped the answer" and no reason. Passing the provider's finish reason through would save a guess.
- With a small model, a long single-file task came back as placeholder bodies while the final message said the work was done. Splitting it into steps of about a hundred lines fixed it. A warning when a patch adds comments such as "implementation goes here" would catch this early.
- In a resumed session, patches often fail with "search text was not found": the model patches from its memory of the file, which is stale after its own earlier edits. Asking it to read each file again right before patching fixed it: one turn spent 14 requests with 5 failed patches, and the next, told to re-read first, finished in 4. Re-reading the file automatically after a failed patch would save those turns.
- The agent cannot see its own session ID. Asked by a repository's instructions to log its work, it wrote a log row with an invented session ID. Exposing the ID to the agent (an environment variable or a tool) would make such rows trustworthy; until then our instructions leave logging to the person who runs the turn.
- In headless turns without a shell tool, the model still tries now and then to run the build, the tests or `git commit`. Each try is refused and counted as a denial, which hides real permission problems in the count. Telling the model at the start which tools it has, or counting tool-not-available apart from denials, would help.
- The result file lists every provider request with its attempt number, and a per-minute rate limit shows up as a failed attempt followed by a retry (`failed_provider_requests`, `retry_of_sequence`, `retry_reason`). That made our quota accounting exact: the retries count against the daily limit, and we could see how many there were.

## Omega
- The type definitions carry the behaviour in their comments: claim leases, replay rules, what the runner journal does with a started step. The Omega check was written from them without guessing.
- When a tool step that is not marked idempotent is interrupted, the resume refuses to run it again, which is the right call. The message names the internal node id (`tool-node-<hash>`) rather than the step id, so it takes a lookup to see which step it was.
- The durable epoch's claim message gives the time the lease ends and says to reconcile the started record. Pointing to `takeOverStepIds` in that message would make the recovery path obvious.
- `verifyChain` on the promotion ledger cannot see a removed last entry; the docs say so. An optional length or head-hash anchor would close that gap.
