# Omega notes

- Imports: use only `@future-agi/omega-core`.
- Tool registration: `new ToolRegistry({ validateInput: true }); registry.register(tool)`.
- SQL journal: `const store = await SqliteOmegaDurableTaskJournalStore.open(dbPath); store.close();`.
- Receipts: `decidePromotion` takes ground-truth receipts from `createGroundTruthReceipt`, and `createOmegaEvidenceProofReceipt` is only for release evidence referenced through `proofReceiptRefs`.
- Ledger: The promotion ledger has its own `verifyChain` over a JSONL file. The memory event log is not needed for it. There is no detection for removing the newest ledger entry because there is no length anchor.

## Results

| Area | Check | Result |
|---|---|---|
| Item resume | Kill during fix, resume from checkpoint (idempotent fix) | resumed at step 3 of 6, run succeeded, fix ran twice, every other step once |
| Item resume | Same, fix tool not marked idempotent | resume failed, fix not run again, prove not run |
| Night recovery | Replay after kill | item:b reported as interrupted |
| Night recovery | Re-run without takeover | item:b refused, claimed by the dead driver until the lease ends |
| Night recovery | Re-run with takeOverStepIds | succeeded, plan and item:a replayed, item:b ran again, report once |
| Promotion | CI proof and SonarQube pass | promote |
| Promotion | CI proof pass, SonarQube fail | reject (failed_receipt) |
| Promotion | LLM review only | reject (weak_only_verification) |
| Promotion | No receipts | needs_human (no_receipt) |
| Promotion | Ledger edited after recording | verifyChain invalid, content_hash_mismatch at seq 1 |

The check in `spikes/omega-check.ts` prints 29 results; all 29 passed.

Observed facts:
- Item resume, idempotent fix tool: the process was killed during fix; the checkpoint resumed at step 3 of 6; the resumed run succeeded; survey, brief, prove, gate and promote ran once and fix ran twice.
- Item resume, fix tool without the idempotent annotation: the resumed run failed and fix was not run again. Omega reported that the tool step is started and its effect is indeterminate, so it will not execute again. Prove did not run.
- Night recovery: after the kill, replay reported item:b as interrupted. A re-run without takeOverStepIds did not run item:b, reporting that the step is claimed by another driver until the lease expires. A re-run with takeOverStepIds succeeded: plan and item:a were replayed from the journal, item:b ran a second time and report ran once.
- Promotion: ci-proof plus sonar-pass gives promote; ci-proof plus sonar-fail gives reject; the LLM review alone gives reject; no receipts gives needs_human. The file ledger verified as intact, and after the reason of the second entry was edited, verifyChain returned valid false with content hash mismatch.

## What this means for the crew
- The fix step must be annotated idempotent and must really be idempotent: it resets the item's worktree to the base commit before it calls Tirion, so a re-run after a crash is safe. Without that, a crash during a fix stops the item until a person looks at it.
- After a crash the night driver takes over the interrupted epoch steps with takeOverStepIds, once it knows the old process is gone, instead of waiting for the ten-minute claim lease.
- The promotion policy matches the merge rules: two independent passing receipts promote, any failing receipt rejects, a model-only review is never enough, and no evidence goes to a person.
- The ledger cannot see a removed last entry, so the morning report records the ledger size and the last hash.
