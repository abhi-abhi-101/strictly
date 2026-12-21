import type { SonarIssue } from "../sonar/client.js";
import { FINAL_LINE } from "../plan/brief.js";

export function shortRuleKey(rule: string): string {
  const index = rule.lastIndexOf(":");
  if (index === -1) {
    return rule;
  }
  return rule.slice(index + 1);
}

export function fixableIssues(issues: readonly SonarIssue[], path: string): SonarIssue[] {
  const suffix = ":" + path;
  return issues.filter((issue) => issue.component.endsWith(suffix)).sort((a, b) => {
    const lineA = a.line;
    const lineB = b.line;
    if (lineA === undefined && lineB === undefined) {
      return 0;
    }
    if (lineA === undefined) {
      return -1;
    }
    if (lineB === undefined) {
      return 1;
    }
    return lineA - lineB;
  });
}

export type SonarRepairInput = {
  path: string;
  failed: readonly string[];
  issues: readonly SonarIssue[];
};

export function sonarRepairBrief(input: SonarRepairInput): string {
  const failedPart =
    input.failed.length === 0 ? "." : ": " + input.failed.join("; ") + ".";
  const line1 = "SonarQube's quality gate failed on the pull request" + failedPart;

  const fixable = fixableIssues(input.issues, input.path);
  const shown = fixable.slice(0, 20);
  const remainder = fixable.length - shown.length;

  const issueLines = shown.map((issue) => {
    const lineStr = issue.line ?? "?";
    return "- line " + lineStr + ": " + shortRuleKey(issue.rule) + ", " + issue.message;
  });

  if (remainder > 0) {
    issueLines.push("- (" + remainder + " more)");
  }

  const line2Header = "The new issues it found in " + input.path + " (line: rule, message):";
  const line3 =
    "Fix these following the same rules as before. Change only the lines named here and the declarations they need. The compiled JavaScript must not change.\n" +
    FINAL_LINE;

  const parts = [line1, [line2Header, ...issueLines].join("\n"), line3];
  return parts.join("\n\n") + "\n";
}
