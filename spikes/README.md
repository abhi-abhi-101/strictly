# Omega check

A standalone check of the Omega features the crew depends on, run against the installed `@future-agi/omega-core`. It is not part of the product.

Run it with:

    npm run typecheck:spikes
    node spikes/omega-check.ts

It needs Node 22.18 or later for type stripping, takes about 25 seconds and works in a fresh temporary folder each time.

What it checks:
- Item resume: a child process is killed while the fix step runs, and the item workflow resumes from its checkpoint. With the fix tool marked idempotent the run finishes and no other step runs twice; without the mark, Omega refuses to run the fix again.
- Night recovery: a night epoch is killed during an item. A re-run waits out the dead driver's claim unless it takes the step over; with `takeOverStepIds` it finishes without repeating finished steps.
- Promotion: the promotion kernel's decisions for passing, failing and missing receipts, and the hash-chained ledger catching an edited entry.
