import { FINAL_LINE } from "./brief.js";

export type AddedLine = { line: number; text: string };

export function addedLines(diff: string): AddedLine[] {
  const result: AddedLine[] = [];
  const lines = diff.split("\n");
  let current = 0;
  for (const line of lines) {
    const hunkMatch = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunkMatch) {
      current = Number(hunkMatch[1]);
      continue;
    }
    if (line.startsWith("+++")) {
      continue;
    }
    if (line.startsWith("+")) {
      result.push({ line: current, text: line.slice(1) });
      current++;
    }
  }
  return result;
}

export const ANY_PATTERN = /(:\s*any\b|\bas any\b|<any\b|\bany\[\]|,\s*any\s*>|\|\s*any\b|\bany\s*\||\(any\b)/;

export const CAST_PATTERN = /\sas\s+(?!const\b)[A-Za-z_({[]/;

export type RepairInput = {
  result: string;
  findings: readonly string[];
  added: readonly AddedLine[];
  jsDiff?: string;
  diagnostics: readonly string[];
  maxPlainCasts: number;
};

export function repairBrief(input: RepairInput): string {
  const parts: string[] = [];

  parts.push("The crew checked your change with the Prover. Result: " + input.result + ".");

  const kept = input.findings.filter((f) => !f.startsWith("emit proof skipped"));
  if (kept.length > 0) {
    let foundBlock = "What it found:";
    for (const f of kept) {
      foundBlock += "\n- " + f;
    }
    parts.push(foundBlock);
  }

  const anyLines = input.added.filter((a) => ANY_PATTERN.test(a.text));
  if (anyLines.length > 0) {
    let anyBlock = "Lines you added that use any (line: text). Replace each any with a real type:";
    for (const a of anyLines) {
      anyBlock += "\n  " + a.line + ": " + a.text.trim();
    }
    parts.push(anyBlock);
  }

  const castLines = input.added.filter((a) => CAST_PATTERN.test(a.text));
  const hasPlainCastsFinding = input.findings.some((f) => f.includes("new plain casts"));
  if (hasPlainCastsFinding && castLines.length > 0) {
    let castBlock = 'Lines you added with an "as" cast. Keep at most ' + input.maxPlainCasts + " in the file:";
    for (const a of castLines) {
      castBlock += "\n  " + a.line + ": " + a.text.trim();
    }
    parts.push(castBlock);
  }

  if (input.jsDiff && input.jsDiff.length > 0) {
    let jsBlock = "Your change altered the compiled JavaScript, which the rules forbid. Put the runtime code back exactly as it was and fix the error with types only:";
    const jsLines = input.jsDiff.split("\n").slice(0, 40);
    for (const l of jsLines) {
      jsBlock += "\n" + l;
    }
    parts.push(jsBlock);
  }

  if (input.diagnostics.length > 0) {
    let diagBlock = "Compiler errors left (file:line:col code message):";
    const diags = input.diagnostics.slice(0, 20);
    for (const d of diags) {
      diagBlock += "\n" + d;
    }
    parts.push(diagBlock);
  }

  parts.push("Fix these following the same rules as before. Change only the lines named here and the declarations they need.\n" + FINAL_LINE);

  return parts.join("\n\n") + "\n";
}

export function noChangeBrief(diagnostics: readonly string[]): string {
  const parts: string[] = [];
  parts.push("You ended your turn without changing any file, and the errors are still there. You have already read the code you need: make the change now with apply_patch, following the same rules as before.");
  if (diagnostics.length > 0) {
    let diagBlock = "Compiler errors left (file:line:col code message):";
    const diags = diagnostics.slice(0, 20);
    for (const d of diags) {
      diagBlock += "\n" + d;
    }
    parts.push(diagBlock);
  }
  parts.push(FINAL_LINE);
  return parts.join("\n\n") + "\n";
}

export type TurnSummary = {
  changed: boolean | undefined;
  summary: string;
  runtimeChange: string | undefined;
};

function parseJsonLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

export function parseFinalText(text: string): TurnSummary {
  const trimmed = text.trim();
  const fallback: TurnSummary = { changed: undefined, summary: trimmed.slice(0, 300), runtimeChange: undefined };
  const lines = trimmed.split("\n");
  const lastLine = (lines[lines.length - 1] ?? "").trim();
  if (!lastLine.startsWith("{")) {
    return fallback;
  }
  const value = parseJsonLine(lastLine);
  if (typeof value !== "object" || value === null) {
    return fallback;
  }
  const changed = "changed" in value && typeof value.changed === "boolean" ? value.changed : undefined;
  const summary = "summary" in value && typeof value.summary === "string" ? value.summary : "";
  const runtimeChange =
    "runtimeChange" in value && typeof value.runtimeChange === "string" && value.runtimeChange.length > 0
      ? value.runtimeChange
      : undefined;
  return { changed, summary, runtimeChange };
}
