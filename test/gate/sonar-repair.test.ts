import { describe, it, expect } from "vitest";
import type { SonarIssue } from "../../src/sonar/client.js";
import { FINAL_LINE } from "../../src/plan/brief.js";
import { shortRuleKey, fixableIssues, sonarRepairBrief } from "../../src/gate/sonar-repair.js";

describe("SonarQube repair brief", () => {
  function issue(line: number | undefined, rule: string, file: string): SonarIssue {
    return {
      key: "k" + (line ?? 0),
      rule,
      component: "proj:" + file,
      line,
      message: "Remove this unnecessary cast.",
    };
  }

  it("keeps only the issues in the item's file, ordered by line", () => {
    const issues = [
      issue(9, "typescript:S4325", "lib/a.ts"),
      issue(3, "typescript:S6571", "lib/a.ts"),
      issue(1, "typescript:S4325", "lib/b.ts"),
      issue(undefined, "typescript:S1854", "lib/a.ts"),
    ];
    const filtered = fixableIssues(issues, "lib/a.ts");
    const lines = filtered.map((i) => i.line);
    expect(lines).toEqual([undefined, 3, 9]);
  });

  it("shortens rule keys", () => {
    expect(shortRuleKey("typescript:S4325")).toBe("S4325");
    expect(shortRuleKey("S4325")).toBe("S4325");
  });

  it("writes a brief with the failed conditions and one line per issue", () => {
    const brief = sonarRepairBrief({
      path: "lib/a.ts",
      failed: ["new_code_smells 2 > 0"],
      issues: [issue(3, "typescript:S4325", "lib/a.ts")],
    });
    expect(brief).toContain("SonarQube's quality gate failed on the pull request: new_code_smells 2 > 0.");
    expect(brief).toContain("The new issues it found in lib/a.ts");
    expect(brief).toContain("- line 3: S4325, Remove this unnecessary cast.");
    expect(brief).toContain("The compiled JavaScript must not change.");
    expect(brief).toContain(FINAL_LINE);
    expect(brief.endsWith("\n")).toBe(true);

    const briefEmpty = sonarRepairBrief({
      path: "lib/a.ts",
      failed: [],
      issues: [],
    });
    expect(briefEmpty.startsWith("SonarQube's quality gate failed on the pull request.")).toBe(true);

    const manyIssues: SonarIssue[] = [];
    for (let i = 1; i <= 25; i++) {
      manyIssues.push(issue(i, "typescript:S4325", "lib/a.ts"));
    }
    const briefMany = sonarRepairBrief({
      path: "lib/a.ts",
      failed: [],
      issues: manyIssues,
    });
    expect(briefMany).toContain("- (5 more)");
  });
});
