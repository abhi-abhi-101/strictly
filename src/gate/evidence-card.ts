import type { GuardCounts, WorkItem } from "../types.js";
import type { FullProof } from "../prove/prover.js";

export type CardFacts = {
  js: { changed: boolean; files: string[]; diff: string };
  dts: { changed: boolean; files: string[]; diff: string };
  guardBefore: GuardCounts;
  guardAfter: GuardCounts;
  guardVerdict: string;
  strict: { flag: string; before: number; after: number }[];
  changedFiles: string[];
  reasons: string[];
};

export function factsOf(proof: FullProof, target: string): CardFacts {
  return {
    js: {
      changed: proof.emit.js.result === "CHANGED",
      files: proof.emit.js.files,
      diff: proof.emit.js.diff
    },
    dts: {
      changed: proof.emit.dts.result === "CHANGED",
      files: proof.emit.dts.files,
      diff: proof.emit.dts.diff
    },
    guardBefore: proof.guard.base,
    guardAfter: proof.guard.head,
    guardVerdict: proof.guard.verdict,
    strict: Object.entries(proof.strict.flags).map(([flag, counts]) => ({
      flag,
      before: counts.base[target] ?? 0,
      after: counts.head[target] ?? 0
    })),
    changedFiles: proof.result.changedFiles,
    reasons: proof.reasons
  };
}

export type Claim = { item: string; tier: "A" | "B"; base: string };

export function claimLine(claim: Claim): string {
  return `<!-- strictly:claim item=${claim.item} tier=${claim.tier} base=${claim.base} -->`;
}

const CLAIM_PATTERN = /<!-- strictly:claim item=(\S+) tier=(A|B) base=([0-9a-f]{40}) -->/;

export function parseClaim(body: string): Claim | undefined {
  const match = CLAIM_PATTERN.exec(body);
  if (match === null) {
    return undefined;
  }
  return { item: match[1], tier: match[2] === "A" ? "A" : "B", base: match[3] };
}

export function suppressions(c: GuardCounts): number {
  return c.tsIgnore + c.tsExpectError + c.tsNocheck + c.eslintDisable + c.nosonar;
}

export function capLines(text: string, max: number): string {
  const lines = text.split("\n");
  if (lines.length <= max) {
    return text;
  }
  return lines.slice(0, max).join("\n") + `\n(${lines.length - max} more lines)`;
}

export type RoundLine = { purpose: string; tier: string };

export type CardInput = {
  item: WorkItem;
  tier: "A" | "B";
  baseSha: string;
  facts: CardFacts;
  night: string;
  position?: { index: number; total: number };
  sessions: string[];
  rounds: RoundLine[];
  summary?: string;
  runtimeChange?: string;
  tsconfig?: string;
};

export function prTitle(item: WorkItem): string {
  return `strictly(${item.job}): ${item.path}`;
}

function jobText(item: WorkItem): string {
  if (item.job === "ratchet") {
    return "ratchet " + (item.flag ?? "noImplicitAny") + " on " + item.path;
  }
  if (item.job === "shortcut") {
    return "shortcut removal in " + item.path;
  }
  if (item.job === "sonar") {
    return "SonarQube findings in " + item.path;
  }
  return item.job + " on " + item.path;
}

export function renderCard(input: CardInput): string {
  const { item, tier, baseSha, facts, night, position, sessions, rounds, summary, runtimeChange } = input;
  const lines: string[] = [];

  lines.push(claimLine({ item: item.id, tier, base: baseSha }));

  if (tier === "A") {
    lines.push("Tier A: the compiled JavaScript and the type declarations are unchanged, so this change cannot alter what the package does at run time.");
  } else {
    const reasons = facts.reasons.length > 0 ? " Reasons: " + facts.reasons.join("; ") + "." : "";
    lines.push("Tier B: a person should review this change." + reasons);
  }

  lines.push("");

  const positionText = position ? "Item " + position.index + " of " + position.total + ": " : "Item: ";
  lines.push("Strictly crew, night " + night + ". " + positionText + jobText(item) + ".");

  if (summary) {
    lines.push("");
    lines.push("What changed, in Tirion's words: " + summary);
  }

  if (runtimeChange) {
    lines.push("Runtime change, in Tirion's words: " + runtimeChange);
  }

  lines.push("");
  lines.push("| Check | Result |");
  lines.push("|---|---|");
  lines.push("| Compiled JavaScript | " + (facts.js.changed ? "changed in " + facts.js.files.join(", ") : "identical") + " |");
  lines.push("| Type declarations | " + (facts.dts.changed ? "changed in " + facts.dts.files.join(", ") : "identical") + " |");
  lines.push("| Files changed | " + facts.changedFiles.join(", ") + " |");
  for (const s of facts.strict) {
    lines.push("| " + s.flag + " errors in " + item.path + " | " + s.before + " before, " + s.after + " after |");
  }
  const b = facts.guardBefore;
  const a = facts.guardAfter;
  lines.push("| Escape hatches in " + item.path + " | any " + b.anyKeyword + " -> " + a.anyKeyword + ", casts " + b.plainCast + " -> " + a.plainCast + ", double casts " + b.doubleCast + " -> " + a.doubleCast + ", non-null " + b.nonNull + " -> " + a.nonNull + ", suppressions " + suppressions(b) + " -> " + suppressions(a) + " |");
  lines.push("| Guard | " + facts.guardVerdict + " |");

  if (facts.js.changed) {
    lines.push("");
    lines.push("<details>");
    lines.push("<summary>JavaScript diff</summary>");
    lines.push("");
    lines.push("```diff");
    lines.push(capLines(facts.js.diff, 150));
    lines.push("```");
    lines.push("</details>");
  }

  if (facts.dts.changed) {
    lines.push("");
    lines.push("<details>");
    lines.push("<summary>Declaration diff</summary>");
    lines.push("");
    lines.push("```diff");
    lines.push(capLines(facts.dts.diff, 150));
    lines.push("```");
    lines.push("</details>");
  }

  lines.push("");
  if (sessions.length > 0) {
    lines.push(`Written by Tirion in session ${sessions.join(", ")}: ${rounds.map((r) => r.purpose + " turn tier " + r.tier).join(", ")}.`);
  } else {
    lines.push("Written by Tirion.");
  }
  lines.push("Check it yourself: strictly prove --repo-dir . --base " + baseSha + " --head <this pull request's head>" + (input.tsconfig ? " --tsconfig " + input.tsconfig : ""));

  return lines.join("\n") + "\n";
}

export type CheckLine = { name: string; conclusion: string };
export type GateCommentInput = { headSha: string; checks: CheckLine[]; sonar: { status: string; failed: string[] } | undefined; decision: string; reasons: string[] };

export const GATE_MARKER = "<!-- strictly:gate -->";

function sonarResult(sonar: { status: string; failed: string[] }): string {
  if (sonar.status === "OK") {
    return "passed";
  }
  if (sonar.status === "ERROR") {
    return "failed: " + sonar.failed.join(", ");
  }
  return sonar.status.toLowerCase();
}

export function gateComment(input: GateCommentInput): string {
  const lines: string[] = [];
  lines.push(GATE_MARKER);
  lines.push("Gate for head " + input.headSha.slice(0, 7) + ":");
  lines.push("");
  lines.push("| Check | Result |");
  lines.push("|---|---|");
  for (const c of input.checks) {
    lines.push("| " + c.name + " | " + c.conclusion + " |");
  }
  if (input.sonar) {
    lines.push("| SonarQube quality gate | " + sonarResult(input.sonar) + " |");
  }
  lines.push("");
  lines.push("Decision: " + input.decision + (input.reasons.length > 0 ? " (" + input.reasons.join("; ") + ")" : "") + ".");
  return lines.join("\n") + "\n";
}
