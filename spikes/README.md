# K2 Omega Spike

This spike tests the Omega workflow runner and durable task epoch execution.

## Running the spike
1. `npm run typecheck:spikes`
2. `node spikes/k2-omega.ts`
The spike requires Node 22.18 or later for type stripping and takes about 25 seconds to run. Each execution uses a fresh temporary directory.

## What it checks
- Part 1: Item workflow with checkpointing and resume.
- Part 2: Durable task epoch execution with recovery.
- Part 3: Promotion kernel and ledger chain verification.

## Disclaimer
Spikes are not part of the product.
