export type Job = "shortcut" | "ratchet" | "sonar" | "types";
export type StrictFlag = "noImplicitAny" | "strictNullChecks";
export type SonarIssueRef = { key: string; rule: string; line?: number; message: string; severity: string; type: string };
export type ShortcutRef = { kind: string; line: number; ageDays: number };
export type WorkItem = { id: string; job: Job; flag?: StrictFlag; path: string; strictErrors: Record<string, number>; diagnostics?: string[]; shortcuts: ShortcutRef[]; sonarIssues: SonarIssueRef[] };
export type Tier = "A" | "B" | "C" | "BLOCKED";
export type GuardCounts = { anyKeyword: number; tsIgnore: number; tsExpectError: number; tsNocheck: number; eslintDisable: number; nosonar: number; doubleCast: number; nonNull: number; definiteAssignment: number; definiteAssignmentDecorated: number; plainCast: number };
export type EmitResult = "IDENTICAL" | "CHANGED";
export type ProofResult = { scopeOk: boolean; guard: GuardCounts; strictClean: boolean; buildOk: boolean; js: EmitResult; dts: EmitResult; changedFiles: string[]; tier: Tier; findings: string[] };
export type ItemStatus = "merged" | "needs_human" | "issue" | "skipped" | "error";
export type ItemOutcome = { id: string; status: ItemStatus; tier: Tier; prNumber?: number; rounds: number; durationMs: number };
export type Brief = { itemId: string; job: Job; path: string; text: string; round: number };
export type EffectState = "new" | "intent" | "done";

export interface NightFacts {
  night: string;
  // The report step adds fields here.
}
