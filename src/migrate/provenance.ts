import type { Ledger } from "../ledger/ledger.js";
import { treeOf } from "../git/worktree.js";

export type ProvenanceResult = {
  ok: boolean;
  expectedTree: string | undefined;
  actualTree: string;
  sessionId: string | undefined;
  reason: string;
};

export async function verifyProvenance(
  ledger: Pick<Ledger, "sessionsFor">,
  repoDir: string,
  itemId: string,
  headSha: string
): Promise<ProvenanceResult> {
  const sessions = ledger.sessionsFor(itemId);
  const validSessions = sessions.filter((s) => s.treeHash !== null);
  const last = validSessions[validSessions.length - 1];
  const actualTree = await treeOf(repoDir, headSha);

  if (!last || last.treeHash === null) {
    return {
      ok: false,
      expectedTree: undefined,
      actualTree,
      sessionId: undefined,
      reason: "no Tirion session recorded for " + itemId,
    };
  }

  const expectedTree = last.treeHash;
  if (expectedTree === actualTree) {
    return {
      ok: true,
      expectedTree,
      actualTree,
      sessionId: last.sessionId,
      reason: "the head tree is the tree Tirion's last turn left",
    };
  }

  return {
    ok: false,
    expectedTree,
    actualTree,
    sessionId: last.sessionId,
    reason: "the head tree " + actualTree + " differs from the last Tirion tree " + expectedTree,
  };
}
