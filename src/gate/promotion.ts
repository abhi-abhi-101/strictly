import fs from "node:fs";
import path from "node:path";
import { createGroundTruthReceipt, createGroundTruthContract, decidePromotion, createPromotionLedger, type GroundTruthVerifier } from "@future-agi/omega-core";
import type { Tier } from "../types.js";

export type Lock = { passed: boolean; detail: string };
export type Locks = { ciProof: Lock | undefined; sonarGate: Lock | undefined };

const CI_VERIFIER: GroundTruthVerifier = { id: "strictly-proof", kind: "execution", trustTier: "strong", independent: true };
const SONAR_VERIFIER: GroundTruthVerifier = { id: "sonarqube-cloud", kind: "static_analysis", trustTier: "medium", independent: true };

export function subjectOf(itemId: string, headSha: string) {
  return { kind: "code", id: itemId, ref: headSha };
}

export function receiptsFor(itemId: string, headSha: string, locks: Locks) {
  const receipts: ReturnType<typeof createGroundTruthReceipt>[] = [];
  const subject = subjectOf(itemId, headSha);

  if (locks.ciProof) {
    receipts.push(createGroundTruthReceipt({
      subject,
      verifier: CI_VERIFIER,
      checks: [{ id: "ci-proof-check", status: locks.ciProof.passed ? "passed" : "failed", assertions: [locks.ciProof.detail] }]
    }));
  }

  if (locks.sonarGate) {
    receipts.push(createGroundTruthReceipt({
      subject,
      verifier: SONAR_VERIFIER,
      checks: [{ id: "sonar-gate-check", status: locks.sonarGate.passed ? "passed" : "failed", assertions: [locks.sonarGate.detail] }]
    }));
  }

  return receipts;
}

export type Verdict = { decision: string; reasonCodes: string[] };

export function decide(itemId: string, headSha: string, locks: Locks, ledger?: { record: (decision: ReturnType<typeof decidePromotion>) => unknown }): Verdict {
  const contract = createGroundTruthContract({ subjectKind: "code", requiredTrustTier: "medium", allowedOracleKinds: ["execution", "static_analysis"] });
  const decision = decidePromotion({
    subject: subjectOf(itemId, headSha),
    producer: { id: "tirion", kind: "agent" },
    receipts: receiptsFor(itemId, headSha, locks),
    contract,
    policy: { minTrustTier: "medium" }
  });

  if (ledger) {
    ledger.record(decision);
  }

  const policy = decision.metadata?.promotionPolicy;
  const reasonCodes =
    typeof policy === "object" && policy !== null && "reasonCodes" in policy && Array.isArray(policy.reasonCodes)
      ? policy.reasonCodes.filter((code: unknown): code is string => typeof code === "string")
      : [];

  return { decision: decision.decision, reasonCodes };
}

export function openPromotionLedger(filePath: string, nowIso: () => string = () => new Date().toISOString()) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  return createPromotionLedger(nowIso, { filePath });
}

export type Action = { action: "merge" | "needs-human" | "issue"; reasons: string[] };
export type ActionInput = { tier: Tier; verdict: Verdict; provenanceOk: boolean; mergesSoFar: number; maxMerges: number };

export function chooseAction(input: ActionInput): Action {
  if (input.tier === "C" || input.tier === "BLOCKED") {
    return { action: "issue", reasons: ["tier " + input.tier] };
  }

  if (input.tier === "A" && input.verdict.decision === "promote" && input.provenanceOk && input.mergesSoFar < input.maxMerges) {
    return { action: "merge", reasons: ["promoted on independent receipts"] };
  }

  const reasons: string[] = [];
  if (input.tier === "B") {
    reasons.push("tier B needs review");
  }
  if (input.tier === "A" && input.verdict.decision !== "promote") {
    reasons.push("the promotion kernel said " + input.verdict.decision + (input.verdict.reasonCodes.length > 0 ? " (" + input.verdict.reasonCodes.join(", ") + ")" : ""));
  }
  if (!input.provenanceOk) {
    reasons.push("the head is not the tree Tirion left");
  }
  if (input.mergesSoFar >= input.maxMerges) {
    reasons.push("the night's merge cap is reached");
  }

  return { action: "needs-human", reasons };
}
