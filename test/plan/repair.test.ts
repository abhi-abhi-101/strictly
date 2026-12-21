import { addedLines, ANY_PATTERN, CAST_PATTERN, repairBrief, noChangeBrief, parseFinalText } from "../../src/plan/repair.js";
import type { RepairInput } from "../../src/plan/repair.js";
import { describe, it, expect } from "vitest";
import { FINAL_LINE } from "../../src/plan/brief.js";

describe("repair", () => {
  it("ignores the no-newline marker when counting added lines", () => {
    const diff = [
      "@@ -1 +1,2 @@",
      "-a",
      "\\ No newline at end of file",
      "+a",
      "+b"
    ].join("\n");
    const lines = addedLines(diff);
    expect(lines).toEqual([
      { line: 1, text: "a" },
      { line: 2, text: "b" }
    ]);
  });

  it("collects added lines with their new line numbers", () => {
    const diff = [
      "diff --git a/lib/a.ts b/lib/a.ts",
      "index 1111111..2222222 100644",
      "--- a/lib/a.ts",
      "+++ b/lib/a.ts",
      "@@ -3 +3 @@ export function f() {",
      "-  const x = [];",
      "+  const x: string[] = [];",
      "@@ -10,0 +11,2 @@",
      "+type WithKey = { key?: number };",
      "+const y = obj as Type<unknown> & WithKey;"
    ].join("\n");

    const lines = addedLines(diff);
    expect(lines).toEqual([
      { line: 3, text: "  const x: string[] = [];" },
      { line: 11, text: "type WithKey = { key?: number };" },
      { line: 12, text: "const y = obj as Type<unknown> & WithKey;" }
    ]);
  });

  it("matches any and plain casts but not as const or words that contain any", () => {
    expect(ANY_PATTERN.test("const a: any = 1;")).toBe(true);
    expect(ANY_PATTERN.test("f(x as any)")).toBe(true);
    expect(ANY_PATTERN.test("const l: any[] = []")).toBe(true);
    expect(ANY_PATTERN.test("Record<string, any>")).toBe(true);
    expect(ANY_PATTERN.test("const company = 1;")).toBe(false);
    expect(ANY_PATTERN.test("anyKey: string")).toBe(false);

    expect(CAST_PATTERN.test("const y = obj as Type<unknown>;")).toBe(true);
    expect(CAST_PATTERN.test("const z = [1] as const;")).toBe(false);
  });

  it("lists the findings, the added lines with any or casts and the compiler errors", () => {
    const input: RepairInput = {
      result: "blocked",
      findings: ["new any: 0 -> 1", "emit proof skipped: build broken"],
      added: [
        { line: 4, text: "  const a: any = 1;" },
        { line: 9, text: "const b = c as Foo;" }
      ],
      diagnostics: ["lib/a.ts:7:3 TS7005 Variable 'x' implicitly has an 'any' type."],
      maxPlainCasts: 3
    };
    const brief = repairBrief(input);
    expect(brief.startsWith("The crew checked your change with the Prover. Result: blocked.\n")).toBe(true);
    expect(brief).toContain("- new any: 0 -> 1");
    expect(brief).not.toContain("emit proof skipped");
    expect(brief).toContain("Lines you added that use any (line: text). Replace each any with a real type:");
    expect(brief).toContain("  4: const a: any = 1;");
    expect(brief).not.toContain("Lines you added with an \"as\" cast");
    expect(brief).toContain("Compiler errors left (file:line:col code message):");
    expect(brief).toContain("lib/a.ts:7:3 TS7005 Variable 'x' implicitly has an 'any' type.");
    expect(brief).not.toContain("altered the compiled JavaScript");
    expect(brief.endsWith(FINAL_LINE + "\n")).toBe(true);
  });

  it("repairBrief includes plain casts when finding mentions plain casts", () => {
    const input: RepairInput = {
      result: "blocked",
      findings: ["5 new plain casts (more than 3)"],
      added: [
        { line: 9, text: "const b = c as Foo;" }
      ],
      diagnostics: [],
      maxPlainCasts: 3
    };
    const brief = repairBrief(input);
    expect(brief).toContain("Keep at most 3 in the file:");
    expect(brief).toContain("  9: const b = c as Foo;");
  });

  it("shows the JavaScript diff and cuts it when it is long", () => {
    const jsDiff = "--- a.js\n+++ a.js\n-old\n+new";
    const brief1 = repairBrief({
      result: "blocked",
      findings: [],
      added: [],
      jsDiff,
      diagnostics: [],
      maxPlainCasts: 3
    });
    expect(brief1).toContain("Your change altered the compiled JavaScript, which the rules forbid. Put the runtime code back exactly as it was and fix the error with types only:");
    expect(brief1).toContain("+new");

    const longLines: string[] = [];
    for (let i = 1; i <= 60; i++) {
      longLines.push("l" + i);
    }
    const brief2 = repairBrief({
      result: "blocked",
      findings: [],
      added: [],
      jsDiff: longLines.join("\n"),
      diagnostics: [],
      maxPlainCasts: 3
    });
    expect(brief2).toContain("l40");
    expect(brief2).not.toContain("l41");
  });

  it("asks for a change and lists compiler errors only when there are some", () => {
    const b1 = noChangeBrief(["lib/a.ts:1:1 TS7006 x"]);
    expect(b1).toContain("without changing any file");
    expect(b1).toContain("Compiler errors left");
    expect(b1).toContain("lib/a.ts:1:1 TS7006 x");
    expect(b1.endsWith(FINAL_LINE + "\n")).toBe(true);

    const b2 = noChangeBrief([]);
    expect(b2).not.toContain("Compiler errors left");
    expect(b2.endsWith(FINAL_LINE + "\n")).toBe(true);
  });

  it("reads the summary and the optional JSON at the end of a reply", () => {
    expect(parseFinalText("Done.\n{\"changed\": true, \"summary\": \"Typed x.\", \"runtimeChange\": null}\n")).toEqual({
      changed: true,
      summary: "Typed x.",
      runtimeChange: undefined
    });
    expect(parseFinalText("Done.\n{\"changed\": true, \"summary\": \"Typed x.\", \"runtimeChange\": \"Added a guard.\"}\n")).toEqual({
      changed: true,
      summary: "Typed x.",
      runtimeChange: "Added a guard."
    });
    expect(parseFinalText("I typed the array.")).toEqual({
      changed: undefined,
      summary: "I typed the array.",
      runtimeChange: undefined
    });
    expect(parseFinalText("{not json")).toEqual({
      changed: undefined,
      summary: "{not json",
      runtimeChange: undefined
    });
    expect(parseFinalText("")).toEqual({
      changed: undefined,
      summary: "",
      runtimeChange: undefined
    });
  });
});
