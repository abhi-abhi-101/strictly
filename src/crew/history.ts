import type { PullRequest } from "../github/client.js";
import type { ItemRow } from "../ledger/ledger.js";

export type NightHistory = {
  failedNights: Record<string, number>;
  openPrPaths: Set<string>;
};

function wasMerged(pr: PullRequest): boolean {
  return pr.merged === true || typeof pr.merged_at === "string";
}

export async function nightHistory(
  rows: readonly ItemRow[],
  getPr: (n: number) => Promise<PullRequest>,
): Promise<NightHistory> {
  const failures = new Map<string, number>();
  const openPrPaths = new Set<string>();
  for (const row of rows) {
    let failed = row.status === "issue";
    if (row.status === "needs_human" && row.prNumber !== null) {
      const pr = await getPr(row.prNumber);
      if (pr.state === "open") {
        openPrPaths.add(row.path);
      } else {
        failed = !wasMerged(pr);
      }
    }
    if (failed) {
      failures.set(row.id, (failures.get(row.id) ?? 0) + 1);
    }
  }
  return { failedNights: Object.fromEntries(failures), openPrPaths };
}
