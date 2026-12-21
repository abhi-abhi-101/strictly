import type { ItemFact, NightFacts } from "./facts.js";

export type Narrative = { text: string; source: "reporter" | "template" };

const REPORTER_NOTE =
  "The paragraph under the headline was written by the Reporter agent from these facts, and every number in it was checked against them.";
const TEMPLATE_NOTE = "The paragraph under the headline comes from a fixed template.";

function plural(n: number, one: string, many: string): string {
  return n + " " + (n === 1 ? one : many);
}

function joinList(parts: string[]): string {
  if (parts.length === 0) {
    return "";
  }
  if (parts.length === 1) {
    return parts[0];
  }
  return parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1];
}

export function headline(facts: NightFacts): string {
  const parts: string[] = [];
  if (facts.counts.merged > 0) {
    parts.push(plural(facts.counts.merged, "fix merged on its own", "fixes merged on their own"));
  }
  if (facts.counts.needsHuman > 0) {
    parts.push(facts.counts.needsHuman + " waiting for you");
  }
  if (facts.counts.issues > 0) {
    parts.push(facts.counts.issues + " we could not do safely");
  }
  if (facts.counts.skipped + facts.counts.errors > 0) {
    parts.push(plural(facts.counts.skipped + facts.counts.errors, "item stopped early", "items stopped early"));
  }
  if (parts.length === 0) {
    return "Nothing finished tonight.";
  }
  return joinList(parts) + ".";
}

export function templateNarrative(facts: NightFacts): string {
  const sentences: string[] = [];
  if (facts.hours !== undefined) {
    sentences.push(
      "The crew worked for " + facts.hours + " hours, and the longest stretch without a person was " + facts.untouchedHours + " hours.",
    );
  }
  if (facts.tirionSessions > 0) {
    const sessions = plural(facts.tirionSessions, "session", "sessions");
    sentences.push("Tirion ran " + sessions + " and used " + plural(facts.modelRequests, "model request", "model requests") + ".");
  }
  const stops = facts.restarts.filter((r) => r.kind === "process.stopped").length;
  if (stops > 0) {
    sentences.push("The night was cut off " + plural(stops, "time", "times") + " and picked up where it stopped.");
  }
  if (facts.sonarRepairs.items > 0) {
    const sent = plural(facts.sonarRepairs.items, "fix", "fixes");
    sentences.push("SonarQube sent " + sent + " back for another round, and " + facts.sonarRepairs.merged + " merged after the repair.");
  }
  if (facts.tiers.BLOCKED > 0) {
    const blocked = plural(facts.tiers.BLOCKED, "fix that tried", "fixes that tried");
    sentences.push("The guard blocked " + blocked + " to silence the type checker instead of fixing the types.");
  }
  if (facts.failures.length > 0) {
    const top = facts.failures[0];
    sentences.push("The most common problem was \"" + top.cause + "\" (" + plural(top.count, "item", "items") + ").");
  }
  return sentences.length > 0 ? sentences.join(" ") : "A quiet night: nothing to tell beyond the lists below.";
}

function walk(value: unknown, result: Set<string>): void {
  if (typeof value === "number") {
    result.add(String(Number(value)));
  } else if (typeof value === "string") {
    const matches = value.match(/\d+(?:\.\d+)?/g);
    if (matches) {
      for (const m of matches) {
        result.add(String(Number(m)));
      }
    }
  } else if (Array.isArray(value)) {
    for (const item of value) {
      walk(item, result);
    }
  } else if (typeof value === "object" && value !== null) {
    for (const [key, val] of Object.entries(value)) {
      if (key !== "lastHash" && key !== "prUrl") {
        walk(val, result);
      }
    }
  }
}

export function allowedNumbers(facts: NightFacts): Set<string> {
  const result = new Set<string>();
  walk(facts, result);
  for (const n of [facts.items.length, facts.setAside.length, facts.counts.skipped + facts.counts.errors]) {
    result.add(String(n));
  }
  return result;
}

export function numbersIn(text: string): string[] {
  const matches = text.match(/\d+(?:\.\d+)?/g);
  return matches ? matches.map((m) => String(Number(m))) : [];
}

const UNITS = "zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve";
const TEENS = "thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen";
const TENS = "twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|dozen|twice";
const NUMBER_WORDS = new RegExp("\\b(?:" + UNITS + "|" + TEENS + "|" + TENS + ")(?:-[a-z]+)?\\b", "gi");

export function numberWords(text: string): string[] {
  return text.match(NUMBER_WORDS) ?? [];
}

export function validateNumbers(text: string, facts: NightFacts): string[] {
  const allowed = allowedNumbers(facts);
  const invalid = new Set<string>(numberWords(text));
  for (const n of numbersIn(text)) {
    if (!allowed.has(n)) {
      invalid.add(n);
    }
  }
  return Array.from(invalid);
}

function prLink(item: ItemFact): string {
  if (item.prNumber === undefined) {
    return "(no pull request)";
  }
  return item.prUrl === undefined ? "#" + item.prNumber : "[#" + item.prNumber + "](" + item.prUrl + ")";
}

function waitingReason(reason: string): string {
  const marker = " needs a person: ";
  const at = reason.indexOf(marker);
  return at === -1 ? reason : reason.slice(at + marker.length);
}

export function renderReport(facts: NightFacts, narrative: Narrative): string {
  const lines: string[] = [];
  lines.push("# Morning report: night of " + facts.night, "");
  lines.push(headline(facts), "", narrative.text, "");

  lines.push("## What got done");
  const mergedItems = facts.items.filter((i) => i.status === "merged");
  if (mergedItems.length === 0) {
    lines.push("- Nothing merged tonight.");
  }
  for (const i of mergedItems) {
    lines.push("- " + prLink(i) + " " + i.path + (i.proof ? ": " + i.proof : ""));
  }
  lines.push("");

  lines.push("## Needs you");
  const needsHumanItems = facts.items.filter((i) => i.status === "needs_human");
  if (needsHumanItems.length === 0) {
    lines.push("- Nothing is waiting for you.");
  }
  for (const i of needsHumanItems) {
    const why = i.reason === undefined ? "" : waitingReason(i.reason);
    const tier = i.tier === undefined || why.includes("tier " + i.tier) ? "" : " (tier " + i.tier + ")";
    lines.push("- " + prLink(i) + " " + i.path + tier + (why === "" ? "" : ": " + why));
  }
  lines.push("");

  lines.push("## Could not do safely");
  const issueItems = facts.items.filter((i) => i.status === "issue");
  if (issueItems.length === 0) {
    lines.push("- Nothing.");
  }
  for (const i of issueItems) {
    const issue = i.issueNumber === undefined ? "" : " (issue #" + i.issueNumber + ")";
    lines.push("- " + i.path + issue + ": " + (i.findings[0] ?? i.reason ?? "no finding recorded"));
  }
  lines.push("");

  lines.push("## Cheats blocked");
  const blockedItems = facts.items.filter((i) => i.guard === "BLOCKED");
  if (blockedItems.length === 0) {
    lines.push("- No fix tried to cheat tonight.");
  }
  for (const i of blockedItems) {
    lines.push("- " + i.path + ": " + (i.findings.length > 0 ? i.findings.join("; ") : "the guard found a suppression"));
  }
  lines.push("");

  lines.push("## SonarQube made us fix");
  const repairedItems = facts.items.filter((i) => i.repairRounds > 0);
  if (repairedItems.length === 0) {
    lines.push("- Nothing.");
  }
  for (const i of repairedItems) {
    const failed = i.sonarFailed.length > 0 ? " (" + i.sonarFailed.join(", ") + ")" : "";
    const merged = i.status === "merged" ? ", then merged" : "";
    lines.push("- " + i.path + ": " + plural(i.repairRounds, "repair round", "repair rounds") + failed + merged);
  }
  lines.push("");

  lines.push("## What went wrong");
  let somethingWentWrong = false;
  for (const f of facts.failures) {
    lines.push("- " + f.cause + ": " + plural(f.count, "item", "items") + " (for example " + f.example + ")");
    somethingWentWrong = true;
  }
  for (const r of facts.restarts) {
    lines.push("- " + r.kind + " at " + r.at + ": " + r.text);
    somethingWentWrong = true;
  }
  if (!facts.logIntact) {
    lines.push("- The run log does not check out. Run npm run verify-run -- runs/" + facts.night + " to see where it breaks.");
    somethingWentWrong = true;
  }
  if (!facts.untouchedReached && facts.hours !== undefined) {
    lines.push("- The crew did not reach its untouched mark tonight.");
    somethingWentWrong = true;
  }
  if (!somethingWentWrong) {
    lines.push("- Nothing went wrong.");
  }
  lines.push("");

  lines.push("## Numbers", "", "| What | Count |", "| --- | --- |");
  lines.push("| Items in the queue | " + facts.items.length + " |");
  lines.push("| Merged | " + facts.counts.merged + " |");
  lines.push("| Waiting for you | " + facts.counts.needsHuman + " |");
  lines.push("| Issues opened | " + facts.counts.issues + " |");
  lines.push("| Stopped early | " + (facts.counts.skipped + facts.counts.errors) + " |");
  lines.push("| Still open | " + facts.counts.open + " |");
  lines.push("| Set aside before the night | " + facts.setAside.length + " |");
  lines.push("| Tirion sessions | " + facts.tirionSessions + " |");
  lines.push("| Model requests | " + facts.modelRequests + " |");
  if (facts.hours !== undefined) {
    lines.push("| Hours worked | " + facts.hours + " |");
  }
  lines.push("| Longest stretch without a person | " + facts.untouchedHours + " hours |", "");

  lines.push("## On the record");
  lines.push("- Run log: " + (facts.logIntact ? "intact" : "does not check out"));
  const { decisions, chainValid, lastHash } = facts.promotions;
  const hash = lastHash ? ", last hash " + lastHash.slice(0, 12) : "";
  lines.push("- Promotion ledger: " + plural(decisions, "decision", "decisions") + ", chain " + (chainValid ? "valid" : "broken") + hash);
  lines.push("- Check it yourself: npm run verify-run -- runs/" + facts.night, "");

  lines.push("## Tomorrow");
  const openItems = facts.items.filter((i) => i.status === "open");
  if (openItems.length === 0 && facts.setAside.length > 0) {
    lines.push("- Tonight's queue is done. " + plural(facts.setAside.length, "item was", "items were") + " set aside for later nights.");
  } else if (openItems.length === 0) {
    lines.push("- The queue is empty.");
  }
  for (const i of openItems) {
    lines.push("- " + i.path + " (" + i.job + ")");
  }
  lines.push("");

  lines.push("## Every item");
  if (facts.items.length === 0) {
    lines.push("- No items tonight.");
  }
  for (const i of facts.items) {
    lines.push("- " + i.id + ": " + i.status + (i.reason ? " (" + i.reason + ")" : ""));
  }
  lines.push("");

  lines.push(narrative.source === "reporter" ? REPORTER_NOTE : TEMPLATE_NOTE, "");

  return lines.join("\n");
}
