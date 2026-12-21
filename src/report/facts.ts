import path from "node:path";
import { readEvents } from "../log/read-events.js";
import { verifyRun } from "../log/verify-run.js";
import { loadQueue } from "../crew/night.js";
import { readItemState } from "../crew/state.js";
import { FixOutputSchema } from "../crew/item-steps.js";
import { ProveOutputSchema } from "../crew/prove-step.js";
import { GateOutputSchema } from "../crew/gate-step.js";
import { PromoteOutputSchema } from "../crew/promote-step.js";
import type { WorkItem } from "../types.js";

export type ItemFact = {
  id: string;
  job: string;
  flag?: string;
  path: string;
  status: "merged" | "needs_human" | "issue" | "skipped" | "error" | "open";
  reason?: string;
  tier?: string;
  prNumber?: number;
  prUrl?: string;
  issueNumber?: number;
  proof?: string;
  guard?: string;
  findings: string[];
  repairRounds: number;
  sonarFailed: string[];
  requests: number;
};

export type NightFacts = {
  night: string;
  startedAt?: string;
  endedAt?: string;
  hours?: number;
  untouchedHours: number;
  untouchedReached: boolean;
  logIntact: boolean;
  counts: {
    merged: number;
    needsHuman: number;
    issues: number;
    skipped: number;
    errors: number;
    open: number;
  };
  tiers: { A: number; B: number; C: number; BLOCKED: number };
  items: ItemFact[];
  setAside: { id: string; reason: string }[];
  modelRequests: number;
  tirionSessions: number;
  restarts: { at: string; kind: string; text: string }[];
  sonarRepairs: { items: number; rounds: number; merged: number };
  strictFilesAdded: { flag: string; files: number }[];
  promotions: { decisions: number; chainValid: boolean; lastHash?: string };
  failures: { cause: string; count: number; example: string }[];
};

export type PromotionView = { size(): number; list(): readonly { hash?: string }[]; verifyChain(): { valid: boolean } };

export function proofLine(facts: { js: { changed: boolean }; dts: { changed: boolean }; guardVerdict: string }): string {
  const word = (changed: boolean): string => (changed ? "changed" : "identical");
  return "JavaScript " + word(facts.js.changed) + ", types " + word(facts.dts.changed) + ", guard " + facts.guardVerdict;
}

export function causeOf(reason: string): string {
  const colon = reason.indexOf(": ");
  const head = colon === -1 ? reason : reason.slice(0, colon);
  return head.replace(/#\d+/g, "").replace(/\s+/g, " ").trim();
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

function itemFact(stateDir: string, item: WorkItem): ItemFact {
  const state = readItemState(stateDir, item.id);
  const fix = FixOutputSchema.safeParse(state?.steps.fix).data;
  const prove = ProveOutputSchema.safeParse(state?.steps.prove).data;
  const gate = GateOutputSchema.safeParse(state?.steps.gate).data;
  const promote = PromoteOutputSchema.safeParse(state?.steps.promote).data;

  const tier = gate?.tier ?? prove?.tier ?? fix?.tier;
  return {
    id: item.id,
    job: item.job,
    ...(item.flag === undefined ? {} : { flag: item.flag }),
    path: item.path,
    status: state?.status ?? "open",
    ...(state?.reason === undefined ? {} : { reason: state.reason }),
    ...(tier === undefined ? {} : { tier }),
    ...(gate?.pr === undefined ? {} : { prNumber: gate.pr.number, prUrl: gate.pr.url }),
    ...(promote?.issueNumber === undefined ? {} : { issueNumber: promote.issueNumber }),
    ...(prove?.facts === undefined ? {} : { proof: proofLine(prove.facts), guard: prove.facts.guardVerdict }),
    findings: gate?.findings ?? prove?.findings ?? [],
    repairRounds: gate?.repairRounds ?? 0,
    sonarFailed: gate?.sonar?.failed ?? [],
    requests: fix?.requests ?? 0,
  };
}

export function nightFacts(input: { stateDir: string; runDir: string; night: string; promotions: PromotionView }): NightFacts {
  const events = readEvents(path.join(input.runDir, "events.jsonl"));
  const startedAt = events.find((e) => e.type === "night.start")?.ts;
  const endedAt = events.findLast((e) => e.type === "night.end")?.ts;
  const hours = startedAt === undefined || endedAt === undefined ? undefined : round1((Date.parse(endedAt) - Date.parse(startedAt)) / 3600000);

  const verify = verifyRun(input.runDir);
  const untouchedHours = round1(verify.untouchedMs / 3600000);
  const logIntact = verify.checks.filter((check) => check.name !== "untouched span").every((check) => check.pass);
  const untouchedReached = events.some((e) => e.type === "untouched.reached");

  const queue = loadQueue(input.stateDir, input.night);
  const items = (queue?.items ?? []).map((item) => itemFact(input.stateDir, item));
  const setAside = queue?.skipped ?? [];

  const withStatus = (status: ItemFact["status"]): number => items.filter((item) => item.status === status).length;
  const withTier = (tier: string): number => items.filter((item) => item.tier === tier).length;
  const counts = {
    merged: withStatus("merged"),
    needsHuman: withStatus("needs_human"),
    issues: withStatus("issue"),
    skipped: withStatus("skipped"),
    errors: withStatus("error"),
    open: withStatus("open"),
  };
  const tiers = { A: withTier("A"), B: withTier("B"), C: withTier("C"), BLOCKED: withTier("BLOCKED") };

  const modelRequests = items.reduce((sum, item) => sum + item.requests, 0);
  const tirionSessions = events.filter((e) => e.type === "tirion.session").length;
  const restarts = events
    .filter((e) => ["process.stopped", "night.resume", "auto-restart", "manual"].includes(e.type))
    .map((e) => ({ at: e.ts, kind: e.type, text: e.text }));

  const repaired = items.filter((item) => item.repairRounds > 0);
  const sonarRepairs = {
    items: repaired.length,
    rounds: repaired.reduce((sum, item) => sum + item.repairRounds, 0),
    merged: repaired.filter((item) => item.status === "merged").length,
  };

  const strictFiles = new Map<string, number>();
  for (const item of items) {
    if (item.status === "merged" && item.job === "ratchet" && item.flag !== undefined) {
      strictFiles.set(item.flag, (strictFiles.get(item.flag) ?? 0) + 1);
    }
  }
  const strictFilesAdded = [...strictFiles]
    .map(([flag, files]) => ({ flag, files }))
    .sort((a, b) => a.flag.localeCompare(b.flag));

  const lastHash = input.promotions.list().at(-1)?.hash;
  const promotions = {
    decisions: input.promotions.size(),
    chainValid: input.promotions.verifyChain().valid,
    ...(lastHash === undefined ? {} : { lastHash }),
  };

  const groups = new Map<string, { cause: string; count: number; example: string }>();
  for (const item of items) {
    if ((item.status === "skipped" || item.status === "error") && item.reason !== undefined) {
      const cause = causeOf(item.reason);
      const group = groups.get(cause);
      if (group === undefined) {
        groups.set(cause, { cause, count: 1, example: item.id + ": " + item.reason });
      } else {
        group.count += 1;
      }
    }
  }
  const failures = [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 3);

  return {
    night: input.night,
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
    ...(hours === undefined ? {} : { hours }),
    untouchedHours,
    untouchedReached,
    logIntact,
    counts,
    tiers,
    items,
    setAside,
    modelRequests,
    tirionSessions,
    restarts,
    sonarRepairs,
    strictFilesAdded,
    promotions,
    failures,
  };
}
