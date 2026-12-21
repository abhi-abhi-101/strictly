import { describe, it, expect } from "vitest";
import { checkScope, isTestFile, STRICT_FILES } from "../../src/prove/scope.js";

describe("scope", () => {
  const target = "lib/a.ts";
  const baseStrict = '{"noImplicitAny": [], "strictNullChecks": []}';

  it("shortcut item, changed lib/a.ts: ok", () => {
    const res = checkScope({
      changed: ["lib/a.ts"],
      target,
      job: "shortcut",
      strictFilesBase: null,
      strictFilesHead: null,
    });
    expect(res.ok).toBe(true);
  });

  it("fails when no file changed", () => {
    const res = checkScope({
      changed: [],
      target,
      job: "shortcut",
      strictFilesBase: null,
      strictFilesHead: null,
    });
    expect(res.ok).toBe(false);
    expect(res.findings).toContain("no files changed");
  });

  it("shortcut item, changed lib/a.ts, package.json: offending", () => {
    const res = checkScope({
      changed: ["lib/a.ts", "package.json"],
      target,
      job: "shortcut",
      strictFilesBase: null,
      strictFilesHead: null,
    });
    expect(res.offending).toContain("package.json");
  });

  it("accepts a ratchet change to the item file and its own flag list", () => {
    const res = checkScope({
      changed: ["lib/a.ts", STRICT_FILES],
      target,
      job: "ratchet",
      flag: "noImplicitAny",
      strictFilesBase: baseStrict,
      strictFilesHead: '{"noImplicitAny": ["lib/a.ts"], "strictNullChecks": []}',
    });
    expect(res.ok).toBe(true);
  });

  it("ratchet, changed lib/a.ts only: not ok (missing strict-files.json)", () => {
    const res = checkScope({
      changed: ["lib/a.ts"],
      target,
      job: "ratchet",
      flag: "noImplicitAny",
      strictFilesBase: baseStrict,
      strictFilesHead: '{"noImplicitAny": ["lib/a.ts"], "strictNullChecks": []}',
    });
    expect(res.ok).toBe(false);
    expect(res.findings.some((f) => f.includes("was not added"))).toBe(true);
  });

  it("ratchet, head adds lib/b.ts instead: offending", () => {
    const res = checkScope({
      changed: ["lib/a.ts", STRICT_FILES],
      target,
      job: "ratchet",
      flag: "noImplicitAny",
      strictFilesBase: baseStrict,
      strictFilesHead: '{"noImplicitAny": ["lib/b.ts"], "strictNullChecks": []}',
    });
    expect(res.ok).toBe(false);
    expect(res.offending).toContain(STRICT_FILES);
  });

  it("ratchet, head adds lib/a.ts to strictNullChecks instead: offending", () => {
    const res = checkScope({
      changed: ["lib/a.ts", STRICT_FILES],
      target,
      job: "ratchet",
      flag: "noImplicitAny",
      strictFilesBase: baseStrict,
      strictFilesHead: '{"noImplicitAny": [], "strictNullChecks": ["lib/a.ts"]}',
    });
    expect(res.ok).toBe(false);
    expect(res.offending).toContain(STRICT_FILES);
  });

  it("ratchet, one removed, one added: offending", () => {
    const res = checkScope({
      changed: ["lib/a.ts", STRICT_FILES],
      target,
      job: "ratchet",
      flag: "noImplicitAny",
      strictFilesBase: '{"noImplicitAny": ["lib/z.ts"], "strictNullChecks": []}',
      strictFilesHead: '{"noImplicitAny": ["lib/a.ts"], "strictNullChecks": []}',
    });
    expect(res.ok).toBe(false);
    expect(res.offending).toContain(STRICT_FILES);
  });

  it("ratchet, head not json: offending", () => {
    const res = checkScope({
      changed: ["lib/a.ts", STRICT_FILES],
      target,
      job: "ratchet",
      flag: "noImplicitAny",
      strictFilesBase: baseStrict,
      strictFilesHead: "not json",
    });
    expect(res.ok).toBe(false);
    expect(res.offending).toContain(STRICT_FILES);
  });

  it("ratchet, base null and head: ok", () => {
    const res = checkScope({
      changed: ["lib/a.ts", STRICT_FILES],
      target,
      job: "ratchet",
      flag: "noImplicitAny",
      strictFilesBase: null,
      strictFilesHead: '{"noImplicitAny": ["lib/a.ts"]}',
    });
    expect(res.ok).toBe(true);
  });

  it("ratchet, base and head adds target twice: not ok", () => {
    const res = checkScope({
      changed: ["lib/a.ts", STRICT_FILES],
      target,
      job: "ratchet",
      flag: "noImplicitAny",
      strictFilesBase: '{"noImplicitAny": ["lib/a.ts"], "strictNullChecks": []}',
      strictFilesHead: '{"noImplicitAny": ["lib/a.ts", "lib/a.ts"], "strictNullChecks": []}',
    });
    expect(res.ok).toBe(false);
  });

  it("shortcut, changed lib/a.ts, test/a.spec.ts: offending", () => {
    const res = checkScope({
      changed: ["lib/a.ts", "test/a.spec.ts"],
      target,
      job: "shortcut",
      strictFilesBase: null,
      strictFilesHead: null,
    });
    expect(res.offending).toContain("test/a.spec.ts");
  });

  it("shortcut, coverage-repair, changed lib/a.ts, test/a.spec.ts: ok", () => {
    const res = checkScope({
      changed: ["lib/a.ts", "test/a.spec.ts"],
      target,
      job: "shortcut",
      roundKind: "coverage-repair",
      strictFilesBase: null,
      strictFilesHead: null,
    });
    expect(res.ok).toBe(true);
  });

  it("tells test files from source files by folder and suffix", () => {
    expect(isTestFile("test/x.ts")).toBe(true);
    expect(isTestFile("lib/x.spec.ts")).toBe(true);
    expect(isTestFile("lib/__tests__/x.ts")).toBe(true);
    expect(isTestFile("e2e/a.ts")).toBe(true);
    expect(isTestFile("lib/testing.ts")).toBe(false);
    expect(isTestFile("lib/contest/x.ts")).toBe(false);
  });

  it("fails a ratchet change that also edits another flag list", () => {
    const res = checkScope({
      changed: ["lib/a.ts", STRICT_FILES],
      target,
      job: "ratchet",
      flag: "noImplicitAny",
      strictFilesBase: baseStrict,
      strictFilesHead: '{"noImplicitAny": ["lib/a.ts"], "strictNullChecks": ["lib/q.ts"]}',
    });
    expect(res.ok).toBe(false);
    expect(res.offending).toContain(STRICT_FILES);
    expect(res.findings.some((f) => f.includes("the strictNullChecks list changed"))).toBe(true);
  });
});
