import { describe, it, expect } from "vitest";
import { shortRuleKey, surveySonarIssues } from "../../src/survey/sonar-issues.js";
import type { SonarIssue } from "../../src/sonar/client.js";

describe("sonarIssues survey and rules", () => {
  it("drops the language prefix from a rule key", () => {
    expect(shortRuleKey("typescript:S4325")).toBe("S4325");
    expect(shortRuleKey("S4325")).toBe("S4325");
  });

  it("keeps open issues of the chosen rules in this project, sorted by line in each file", async () => {
    const seen: unknown[] = [];
    const issues: SonarIssue[] = [
      { key: "k1", rule: "typescript:S4325", component: "p:lib/a.ts", line: 9, message: "m" },
      { key: "k2", rule: "typescript:S4325", component: "p:lib/a.ts", line: 2, message: "m" },
      { key: "k3", rule: "typescript:S1186", component: "p:lib/a.ts", line: 1, message: "m" },
      { key: "k4", rule: "typescript:S6571", component: "p:lib/b.ts", message: "m" },
      { key: "k5", rule: "typescript:S4325", component: "other:lib/c.ts", line: 1, message: "m" },
    ];

    const stub = {
      searchIssues: async (filter: unknown) => {
        seen.push(filter);
        return issues;
      },
    };

    const survey = await surveySonarIssues(stub, "p", ["S4325", "S6571"]);

    expect(survey.total).toBe(5);
    expect(survey.kept).toBe(3);
    expect(survey.files["lib/a.ts"].map((i) => i.key)).toEqual(["k2", "k1"]);
    expect(survey.files["lib/b.ts"].map((i) => i.key)).toEqual(["k4"]);
    expect(seen).toEqual([
      { componentKeys: "p", types: ["CODE_SMELL", "BUG"], resolved: false },
    ]);
  });
});
