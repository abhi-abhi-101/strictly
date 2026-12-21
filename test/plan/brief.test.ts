import { describe, it, expect } from "vitest";
import { recipesFor } from "../../src/plan/recipes.js";
import { initialBrief, ageText, FINAL_LINE } from "../../src/plan/brief.js";
import type { WorkItem } from "../../src/types.js";

describe("recipes and brief", () => {
  const baseItem: WorkItem = {
    id: "ratchet:noImplicitAny:lib/a.ts",
    job: "ratchet",
    flag: "noImplicitAny",
    path: "lib/a.ts",
    strictErrors: { TS7053: 2, TS7005: 1 },
    diagnostics: ["lib/a.ts:3:5 TS7005 Variable 'x' implicitly has an 'any[]' type."],
    shortcuts: [],
    sonarIssues: []
  };

  it("picks the recipes that match the error codes of a flag", () => {
    const list1 = recipesFor("noImplicitAny", ["TS7053", "TS7005"]);
    expect(list1.length).toBe(2);
    expect(list1[0].startsWith("A variable whose type ends up as any")).toBe(true);
    expect(list1[1].startsWith("An object read with a key")).toBe(true);

    const list2 = recipesFor("noImplicitAny", ["TS2345"]);
    expect(list2).toEqual([]);

    const list3 = recipesFor("strictNullChecks", ["TS18048"]);
    expect(list3.length).toBe(2);
  });

  it("ratchet brief for base item", () => {
    const brief = initialBrief(baseItem, { maxPlainCasts: 3 });
    expect(brief).toContain("compiler option noImplicitAny");
    expect(brief).toContain("File: lib/a.ts");
    expect(brief).toContain("It has 3 errors under noImplicitAny");
    expect(brief).toContain("lib/a.ts:3:5 TS7005 Variable 'x' implicitly has an 'any[]' type.");
    expect(brief).toContain("How to fix these kinds of error:");
    expect(brief).toContain("- A variable whose type ends up as any");
    expect(brief).toContain("at most 3 \"as\" casts in the whole file");
    expect(brief).toContain("add \"lib/a.ts\" to the \"noImplicitAny\" list");
    expect(brief).toContain("Never write the word any");
    expect(brief.endsWith(FINAL_LINE + "\n")).toBe(true);
  });

  it("writes a strictNullChecks brief with its own limits and without the any rule", () => {
    const item: WorkItem = {
      ...baseItem,
      id: "ratchet:strictNullChecks:lib/a.ts",
      flag: "strictNullChecks",
      strictErrors: { TS18048: 1 },
      diagnostics: []
    };
    const brief = initialBrief(item, { maxPlainCasts: 3 });
    expect(brief).toContain("(no messages recorded)");
    expect(brief).toContain("at most three non-null assertions");
    expect(brief).toContain("add \"lib/a.ts\" to the \"strictNullChecks\" list");
    expect(brief).not.toContain("Never write the word any");
  });

  it("ratchet brief without matching recipes", () => {
    const item: WorkItem = {
      ...baseItem,
      strictErrors: { TS9999: 1 },
      diagnostics: []
    };
    const brief = initialBrief(item, { maxPlainCasts: 3 });
    expect(brief).not.toContain("How to fix these kinds of error:");
  });

  it("shortcut brief and shortcut limits", () => {
    const item: WorkItem = {
      ...baseItem,
      id: "shortcut:lib/a.ts",
      job: "shortcut",
      flag: undefined,
      strictErrors: {},
      shortcuts: [
        { kind: "plainCast", line: 9, ageDays: 3 },
        { kind: "anyKeyword", line: 2, ageDays: 0 }
      ]
    };
    const brief = initialBrief(item, { maxPlainCasts: 3 });
    expect(brief).toContain("- line 9: an \"as\" cast, added 3 days ago");
    expect(brief).toContain("- line 2: an explicit any, added today");
    expect(brief).not.toContain("strict-files.json");

    const manyShortcuts = [];
    for (let i = 1; i <= 12; i++) {
      manyShortcuts.push({ kind: "anyKeyword", line: i, ageDays: 1 });
    }
    const itemMany: WorkItem = {
      ...baseItem,
      id: "shortcut:lib/a.ts",
      job: "shortcut",
      flag: undefined,
      strictErrors: {},
      shortcuts: manyShortcuts
    };
    const briefMany = initialBrief(itemMany, { maxPlainCasts: 3 });
    const matches = briefMany.match(/- line /g);
    expect(matches).not.toBeNull();
    expect(matches?.length).toBe(10);
  });

  it("sonar brief with and without rules", () => {
    const item: WorkItem = {
      ...baseItem,
      id: "sonar:lib/a.ts",
      job: "sonar",
      flag: undefined,
      strictErrors: {},
      sonarIssues: [
        { key: "k1", rule: "typescript:S4325", line: 4, message: "This assertion is unnecessary.", severity: "MINOR", type: "CODE_SMELL" },
        { key: "k2", rule: "typescript:S6571", message: "Remove this redundant type.", severity: "MINOR", type: "CODE_SMELL" }
      ]
    };
    const briefWithRules = initialBrief(item, {
      maxPlainCasts: 3,
      rules: { "typescript:S4325": { name: "Redundant casts", summary: "Remove casts that do not change the type." } }
    });
    expect(briefWithRules).toContain("- line 4: S4325 This assertion is unnecessary.");
    expect(briefWithRules).toContain("- file: S6571 Remove this redundant type.");
    expect(briefWithRules).toContain("About these rules:");
    expect(briefWithRules).toContain("- S4325 (Redundant casts): Remove casts that do not change the type.");

    const briefWithoutRules = initialBrief(item, { maxPlainCasts: 3 });
    expect(briefWithoutRules).not.toContain("About these rules:");
  });

  it("says how many days ago a shortcut was added", () => {
    expect(ageText(0)).toBe("added today");
    expect(ageText(1)).toBe("added 1 day ago");
    expect(ageText(5)).toBe("added 5 days ago");
  });

  it("initialBrief throws on invalid jobs or missing flags", () => {
    expect(() => initialBrief({ ...baseItem, job: "types" }, { maxPlainCasts: 3 })).toThrow();
    expect(() => initialBrief({ ...baseItem, job: "ratchet", flag: undefined }, { maxPlainCasts: 3 })).toThrow();
  });
});
