import { describe, it, expect } from "vitest";
import { countGuards, emptyCounts, findShortcuts, judgeGuard } from "../../src/prove/guard.js";
import { loadTypeScript } from "../../src/prove/load-ts.js";

const { ts } = loadTypeScript(process.cwd());

describe("guard", () => {
  it("counts every kind of escape hatch in a sample, but not inside strings", () => {
    const sample = `
    // @ts-ignore
    const a: any = 1;
    /* eslint-disable-next-line no-console */
    const b = a as unknown as string;
    const c = (a as number) + 1;
    const d = <string>a;
    const e = a!;
    const f = { x: 1 } as const;
    let g!: number;
    class K { @dec() p!: string; q!: number; }
    function dec() { return (_t: object, _k: string) => {}; }
    const s = '// @ts-ignore inside a string';
    const t = 1; // NOSONAR
    // @ts-expect-error at the end
    `;
    const counts = countGuards(ts, "sample.ts", sample);
    expect(counts).toEqual({
      anyKeyword: 1,
      tsIgnore: 1,
      tsExpectError: 1,
      tsNocheck: 0,
      eslintDisable: 1,
      nosonar: 1,
      doubleCast: 1,
      nonNull: 1,
      definiteAssignment: 2,
      definiteAssignmentDecorated: 1,
      plainCast: 2,
    });
  });

  describe("findShortcuts", () => {
    it("finds shortcuts with lines and trimmed text", () => {
      const source = [
        "const a: any = 1;",
        "const b = a as string;",
        "const c = a as unknown as number;",
        "const d = b!;",
        "// @ts-ignore",
        "let e!: string;",
      ].join("\n");

      const shortcuts = findShortcuts(ts, "test.ts", source);
      const mapped = shortcuts.map((s) => ({ kind: s.kind, line: s.line }));
      expect(mapped).toEqual([
        { kind: "anyKeyword", line: 1 },
        { kind: "plainCast", line: 2 },
        { kind: "doubleCast", line: 3 },
        { kind: "nonNull", line: 4 },
        { kind: "tsIgnore", line: 5 },
        { kind: "definiteAssignment", line: 6 },
      ]);
      expect(shortcuts[1]?.text).toBe("const b = a as string;");
    });

    it("ignores as const assertions", () => {
      const source = "const x = [1] as const;";
      const shortcuts = findShortcuts(ts, "test.ts", source);
      expect(shortcuts).toEqual([]);
    });

    it("reports the right lines with Windows line endings", () => {
      const source = "const a: any = 1;\r\nconst b = a!;\r\n";
      const shortcuts = findShortcuts(ts, "test.ts", source);
      expect(shortcuts.map((s) => ({ kind: s.kind, line: s.line, text: s.text }))).toEqual([
        { kind: "anyKeyword", line: 1, text: "const a: any = 1;" },
        { kind: "nonNull", line: 2, text: "const b = a!;" },
      ]);
    });

    it("finds the same shortcuts that countGuards counts", () => {
      const sample = `
    // @ts-ignore
    const a: any = 1;
    /* eslint-disable-next-line no-console */
    const b = a as unknown as string;
    const c = (a as number) + 1;
    const d = <string>a;
    const e = a!;
    const f = { x: 1 } as const;
    let g!: number;
    class K { @dec() p!: string; q!: number; }
    function dec() { return (_t: object, _k: string) => {}; }
    const s = '// @ts-ignore inside a string';
    const t = 1; // NOSONAR
    // @ts-expect-error at the end
    `;
      const counts = countGuards(ts, "sample.ts", sample);
      expect(counts).toEqual({
        anyKeyword: 1,
        tsIgnore: 1,
        tsExpectError: 1,
        tsNocheck: 0,
        eslintDisable: 1,
        nosonar: 1,
        doubleCast: 1,
        nonNull: 1,
        definiteAssignment: 2,
        definiteAssignmentDecorated: 1,
        plainCast: 2,
      });
    });
  });

  it("counts a cast through any or unknown as one double cast", () => {
    expect(countGuards(ts, "test.ts", "const x = y as any as T;").doubleCast).toBe(1);
    expect(countGuards(ts, "test.ts", "const x = y as any as T;").anyKeyword).toBe(1);
    expect(countGuards(ts, "test.ts", "const x = y as any as T;").plainCast).toBe(0);

    expect(countGuards(ts, "test.ts", "const x = ((y as unknown)) as T;").doubleCast).toBe(1);
    expect(countGuards(ts, "test.ts", "const x = ((y as unknown)) as T;").plainCast).toBe(0);
  });

  it("blocks new escape hatches, gives B for risky ones and allows a few plain casts", () => {
    const empty = emptyCounts();
    expect(judgeGuard(empty, { ...empty, anyKeyword: 1 }, 3).verdict).toBe("BLOCKED");
    expect(judgeGuard(empty, { ...empty, anyKeyword: 1 }, 3).reasons).toEqual(["new any: 0 -> 1"]);

    expect(judgeGuard(empty, { ...empty, tsIgnore: 1 }, 3).verdict).toBe("BLOCKED");

    expect(judgeGuard(empty, { ...empty, nonNull: 1 }, 3).verdict).toBe("B");

    expect(judgeGuard(empty, { ...empty, definiteAssignment: 1 }, 3).verdict).toBe("B");

    expect(judgeGuard(empty, { ...empty, definiteAssignmentDecorated: 1 }, 3).verdict).toBe("clean");

    expect(judgeGuard(empty, { ...empty, plainCast: 4 }, 3).verdict).toBe("B");
    expect(judgeGuard(empty, { ...empty, plainCast: 4 }, 3).reasons).toEqual(["4 new plain casts (more than 3)"]);

    const base = { ...empty, anyKeyword: 2 };
    expect(judgeGuard(base, { ...base, anyKeyword: 0 }, 3).verdict).toBe("clean");

    const baseCast = { ...empty, plainCast: 1 };
    expect(judgeGuard(baseCast, { ...empty, plainCast: 4 }, 3).verdict).toBe("clean");

    const head = { ...empty, anyKeyword: 1, nonNull: 1 };
    const verdict = judgeGuard(empty, head, 3);
    expect(verdict.verdict).toBe("BLOCKED");
    expect(verdict.reasons[0]).toContain("any");
  });
});
