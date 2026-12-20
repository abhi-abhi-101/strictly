# Tool feedback

## Tirion
- Headless turns with `--prompt-permission-mode fail-on-ask` and `--access workspace` can patch existing files without approval, but creating a new file inside the workspace asks, which ends the run. The error message names the exact `Edit(...)` allow rules to add, which made it quick to fix with a settings file.
- When Gemini stops an answer (here, asked to write out the full MIT licence), the run fails with "the provider stopped the answer" and no reason. Passing the provider's finish reason through would save a guess.

## Omega
No notes yet.
