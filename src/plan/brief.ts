import type { StrictFlag, WorkItem } from "../types.js";
import { recipesFor } from "./recipes.js";

export const SHORTCUT_NAMES: Readonly<Record<string, string>> = {
  anyKeyword: "an explicit any",
  plainCast: "an \"as\" cast",
  doubleCast: "a double cast (as unknown as)",
  nonNull: "a non-null assertion (!)",
  tsIgnore: "a @ts-ignore comment",
  tsExpectError: "a @ts-expect-error comment",
  tsNocheck: "a @ts-nocheck comment",
  eslintDisable: "an eslint-disable comment",
  nosonar: "a NOSONAR comment",
  definiteAssignment: "a definite assignment (!:)",
  definiteAssignmentDecorated: "a definite assignment (!:) on a decorated property"
};

export type RuleInfo = { name: string; summary: string };
export type BriefOptions = { maxPlainCasts: number; rules?: Readonly<Record<string, RuleInfo>> };

export const FINAL_LINE = "End your reply with one line of JSON and nothing after it: {\"changed\": true or false, \"summary\": \"what you changed, in one sentence\", \"runtimeChange\": null or \"why the JavaScript had to change\"}";

export function ageText(days: number): string {
  if (days === 0) {
    return "added today";
  }
  if (days === 1) {
    return "added 1 day ago";
  }
  return "added " + days + " days ago";
}

export function initialBrief(item: WorkItem, options: BriefOptions): string {
  if (item.job === "ratchet") {
    if (!item.flag) {
      throw new Error("no brief for " + item.id);
    }
    return ratchetBrief(item, item.flag, options);
  }
  if (item.job === "shortcut") {
    return shortcutBrief(item, options);
  }
  if (item.job === "sonar") {
    return sonarBrief(item, options);
  }
  throw new Error("no brief for " + item.id);
}

function ratchetBrief(item: WorkItem, flag: StrictFlag, options: BriefOptions): string {
  let count = 0;
  for (const k of Object.keys(item.strictErrors)) {
    count += item.strictErrors[k];
  }
  const messages = item.diagnostics ?? [];
  const recipeTexts = recipesFor(flag, Object.keys(item.strictErrors));
  const p = item.path;
  const m = options.maxPlainCasts;

  const lines: string[] = [];
  lines.push("Fix one file in this TypeScript project so that it compiles cleanly with the compiler option " + flag + ". You have file tools only (read, search, patch). You cannot run the compiler, and nobody will answer questions, so read the types you rely on before you use them.");
  lines.push("");
  lines.push("File: " + p);
  lines.push("It has " + count + " errors under " + flag + " (file:line:col code message):");
  if (messages.length === 0) {
    lines.push("(no messages recorded)");
  } else {
    for (const msg of messages) {
      lines.push(msg);
    }
  }
  lines.push("");
  if (recipeTexts.length > 0) {
    lines.push("How to fix these kinds of error:");
    for (const rt of recipeTexts) {
      lines.push("- " + rt);
    }
    lines.push("");
  }
  lines.push("Rules:");
  lines.push("1. Change only " + p + ", and add one entry to strict-files.json (rule 6). Do not touch any other file.");
  if (flag === "noImplicitAny") {
    lines.push("2. For noImplicitAny: Change types only. The compiled JavaScript must come out exactly as before: do not add, remove, reorder or rewrite any statement, condition, call or expression. What you may add: type annotations, type and interface declarations, type-only imports (import type { X } from \"...\"), and at most " + m + " \"as\" casts in the whole file.");
    lines.push("3. For noImplicitAny: Never write the word any anywhere (not in any[], Record<string, any> or \"as any\"), and never write as unknown as, @ts-ignore, @ts-expect-error, @ts-nocheck, eslint-disable or NOSONAR. Do not use the non-null operator (!).");
  } else {
    lines.push("2. For strictNullChecks: Prefer changes to types only, which leave the compiled JavaScript exactly as it is. Never change what the code does for inputs it handled before.");
    lines.push("3. For strictNullChecks: Never write any, as unknown as, @ts-ignore, @ts-expect-error, @ts-nocheck, eslint-disable or NOSONAR. At most " + m + " \"as\" casts and at most three non-null assertions (!) in the whole file.");
  }
  lines.push("4. Prefer types that already exist in the project or in its imports. Read the code that calls the function and the code that uses the value to choose each type.");
  lines.push("5. Keep exported names. If an exported signature needs a type, use exactly what its callers already pass.");
  lines.push("6. In strict-files.json, add \"" + p + "\" to the \"" + flag + "\" list. Keep the rest of that file exactly as it is.");
  lines.push("7. Change only the lines the errors point at and the declarations they need (for example a type declared below the imports). Do not tidy, reformat or rename anything else.");
  lines.push("Before you finish, read your changed lines once more and check rules 2, 3 and 7.");
  lines.push(FINAL_LINE);
  return lines.join("\n") + "\n";
}

function shortcutBrief(item: WorkItem, options: BriefOptions): string {
  const p = item.path;
  const m = options.maxPlainCasts;
  const shortcuts = item.shortcuts.slice(0, 10);

  const lines: string[] = [];
  lines.push("Remove the shortcuts listed below from one file in this TypeScript project by giving the code precise types. You have file tools only (read, search, patch). You cannot run the compiler, and nobody will answer questions, so read the types you rely on before you use them.");
  lines.push("");
  lines.push("File: " + p);
  lines.push("Shortcuts, newest first:");
  for (const s of shortcuts) {
    const name = SHORTCUT_NAMES[s.kind] ?? s.kind;
    lines.push("- line " + s.line + ": " + name + ", " + ageText(s.ageDays));
  }
  lines.push("");
  lines.push("How to remove them:");
  lines.push("- An explicit any: replace it with the real type of the value. Read the code that produces the value and the code that uses it.");
  lines.push("- An \"as\" cast: remove it when the value already has that type; otherwise give the value its real type where it is declared, so the cast is no longer needed.");
  lines.push("- A double cast, a non-null assertion (!) or a comment that silences the compiler or a linter: make the types precise so the shortcut is not needed. If only a runtime check could replace it, keep that shortcut and say so in your summary.");
  lines.push("");
  lines.push("Rules:");
  lines.push("1. Change only " + p + ". Do not touch any other file.");
  lines.push("2. Change types only. The compiled JavaScript must come out exactly as before. What you may add: type annotations, type and interface declarations, and type-only imports.");
  lines.push("3. Never add a new shortcut: no new any, as unknown as, @ts-ignore, @ts-expect-error, @ts-nocheck, eslint-disable, NOSONAR or non-null assertion (!), and at most " + m + " new \"as\" casts.");
  lines.push("4. Keep exported names, and keep every exported signature compatible with what its callers pass.");
  lines.push("5. Change only the listed lines and the declarations they need. Do not tidy, reformat or rename anything else.");
  lines.push("Before you finish, read your changed lines once more and check rules 2, 3 and 5.");
  lines.push(FINAL_LINE);
  return lines.join("\n") + "\n";
}

function sonarBrief(item: WorkItem, options: BriefOptions): string {
  const p = item.path;
  const m = options.maxPlainCasts;
  const issues = item.sonarIssues;

  function shortRule(rule: string): string {
    const idx = rule.lastIndexOf(":");
    if (idx !== -1) {
      return rule.slice(idx + 1);
    }
    return rule;
  }

  const ruleKeys: string[] = [];
  for (const iss of issues) {
    if (!ruleKeys.includes(iss.rule)) {
      ruleKeys.push(iss.rule);
    }
  }

  const lines: string[] = [];
  lines.push("Fix the SonarQube findings listed below in one file of this TypeScript project. You have file tools only (read, search, patch). You cannot run the compiler or the analysis, and nobody will answer questions, so read the types you rely on before you use them.");
  lines.push("");
  lines.push("File: " + p);
  lines.push("Findings:");
  for (const iss of issues) {
    const r = shortRule(iss.rule);
    if (iss.line !== undefined) {
      lines.push("- line " + iss.line + ": " + r + " " + iss.message);
    } else {
      lines.push("- file: " + r + " " + iss.message);
    }
  }

  const rulesMap = options.rules;
  if (rulesMap) {
    let hasAny = false;
    for (const rk of ruleKeys) {
      if (rulesMap[rk]) {
        hasAny = true;
        break;
      }
    }
    if (hasAny) {
      lines.push("");
      lines.push("About these rules:");
      for (const rk of ruleKeys) {
        const info = rulesMap[rk];
        if (info) {
          lines.push("- " + shortRule(rk) + " (" + info.name + "): " + info.summary);
        }
      }
    }
  }

  lines.push("");
  lines.push("Rules:");
  lines.push("1. Change only " + p + ". Do not touch any other file.");
  lines.push("2. Keep the compiled JavaScript exactly as it is, unless a finding cannot be fixed any other way; then make the smallest change and give the reason in runtimeChange.");
  lines.push("3. Never add any, as unknown as, @ts-ignore, @ts-expect-error, @ts-nocheck, eslint-disable, NOSONAR or a non-null assertion (!), and at most " + m + " new \"as\" casts.");
  lines.push("4. Change only the listed lines and the declarations they need. Do not tidy, reformat or rename anything else.");
  lines.push("Before you finish, read your changed lines once more and check rules 2, 3 and 4.");
  lines.push(FINAL_LINE);
  return lines.join("\n") + "\n";
}
