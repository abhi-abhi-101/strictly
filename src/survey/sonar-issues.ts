import type { SonarIssue, SonarClient } from "../sonar/client.js";

export type SonarSurvey = {
  total: number;
  kept: number;
  files: Record<string, SonarIssue[]>;
};

export function shortRuleKey(rule: string): string {
  const idx = rule.lastIndexOf(":");
  if (idx === -1) return rule;
  return rule.slice(idx + 1);
}

export async function surveySonarIssues(
  client: Pick<SonarClient, "searchIssues">,
  projectKey: string,
  rules: readonly string[]
): Promise<SonarSurvey> {
  const issues = await client.searchIssues({
    componentKeys: projectKey,
    types: ["CODE_SMELL", "BUG"],
    resolved: false,
  });

  const ruleSet = new Set(rules.map((r) => shortRuleKey(r)));
  const prefix = projectKey + ":";

  const files: Record<string, SonarIssue[]> = {};
  let kept = 0;

  for (const issue of issues) {
    const rKey = shortRuleKey(issue.rule);
    if (!ruleSet.has(rKey)) continue;
    if (!issue.component.startsWith(prefix)) continue;

    const path = issue.component.slice(prefix.length);
    kept++;

    if (!files[path]) {
      files[path] = [];
    }
    files[path].push(issue);
  }

  for (const path of Object.keys(files)) {
    files[path].sort((a, b) => {
      const lineA = a.line ?? -1;
      const lineB = b.line ?? -1;
      if (lineA !== lineB) {
        return lineA - lineB;
      }
      return a.key.localeCompare(b.key);
    });
  }

  return {
    total: issues.length,
    kept,
    files,
  };
}
