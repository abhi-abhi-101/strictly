import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { strictCheck, projectDiagnostics } from "../../src/prove/strict-check.js";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const { ts } = loadTypeScript(process.cwd());

function writeProject(dir: string, files: Record<string, string>) {
  const tsconfig = {
    compilerOptions: {
      strict: false,
      noImplicitAny: false,
      strictNullChecks: false,
      target: "ES2022",
      module: "nodenext",
      moduleResolution: "nodenext",
      rootDir: "./src",
      outDir: "./dist",
      declaration: true,
      types: [],
      skipLibCheck: true,
    },
    include: ["src/**/*"],
  };
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify(tsconfig));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
}

describe("strict check", { timeout: 60000 }, () => {
  let tmpDir: string;
  let baseDir: string;
  let headDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-strict-"));
    baseDir = path.join(tmpDir, "base");
    headDir = path.join(tmpDir, "head");
    fs.mkdirSync(baseDir);
    fs.mkdirSync(headDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true });
  });

  it("counts implicit any errors per file only when the flag is on", () => {
    writeProject(baseDir, { "src/a.ts": "export function f(x) { return x; }\n" });
    const res = projectDiagnostics(ts, baseDir, "tsconfig.json", {});
    expect(res.counts).toEqual({});
    const res2 = projectDiagnostics(ts, baseDir, "tsconfig.json", { noImplicitAny: true });
    expect(res2.counts).toEqual({ "src/a.ts": 1 });
    expect(res2.messages[0]).toMatch(/^src\/a\.ts:1:\d+ TS7006 /);
  });

  it("counts null check errors per file", () => {
    writeProject(baseDir, { "src/b.ts": "export function g(s: string | undefined) { return s.length; }\n" });
    const res = projectDiagnostics(ts, baseDir, "tsconfig.json", { strictNullChecks: true });
    expect(res.counts).toEqual({ "src/b.ts": 1 });
  });

  it("passes a ratchet fix that clears the item file", () => {
    writeProject(baseDir, { "src/a.ts": "export function f(x) { return x; }\n" });
    writeProject(headDir, { "src/a.ts": "export function f(x: number) { return x; }\n" });
    const res = strictCheck(ts, {
      baseDir,
      headDir,
      tsconfig: "tsconfig.json",
      job: "ratchet",
      flag: "noImplicitAny",
      target: "src/a.ts",
      flags: ["noImplicitAny", "strictNullChecks"],
      strictFilesHead: { noImplicitAny: ["src/a.ts"], strictNullChecks: [] },
    });
    expect(res.strictOk).toBe(true);
    expect(res.buildOk).toBe(true);
  });

  it("counts a ratchet item's own flag at the base and records only that flag", () => {
    writeProject(baseDir, { "src/a.ts": "export function f(x) { return x; }\n" });
    writeProject(headDir, { "src/a.ts": "export function f(x: number) { return x; }\n" });
    const res = strictCheck(ts, {
      baseDir,
      headDir,
      tsconfig: "tsconfig.json",
      job: "ratchet",
      flag: "noImplicitAny",
      target: "src/a.ts",
      flags: ["noImplicitAny", "strictNullChecks"],
      strictFilesHead: { noImplicitAny: ["src/a.ts"], strictNullChecks: [] },
    });
    expect(Object.keys(res.flags)).toEqual(["noImplicitAny"]);
    expect(res.flags.noImplicitAny.base["src/a.ts"]).toBe(1);
    expect(res.flags.noImplicitAny.head["src/a.ts"] ?? 0).toBe(0);
  });

  it("fails a ratchet fix that leaves errors in the item file", () => {
    writeProject(baseDir, { "src/a.ts": "export function f(x) { return x; }\n" });
    writeProject(headDir, { "src/a.ts": "export function f(x) { return x; }\n" });
    const res = strictCheck(ts, {
      baseDir,
      headDir,
      tsconfig: "tsconfig.json",
      job: "ratchet",
      flag: "noImplicitAny",
      target: "src/a.ts",
      flags: ["noImplicitAny", "strictNullChecks"],
      strictFilesHead: { noImplicitAny: ["src/a.ts"], strictNullChecks: [] },
    });
    expect(res.strictOk).toBe(false);
    expect(res.findings[0]).toContain("src/a.ts has 1 errors");
    expect(res.diagnostics[0]).toMatch(/^src\/a\.ts:1:/);
  });

  it("fails when another listed file still has errors", () => {
    writeProject(baseDir, { "src/a.ts": "export function f(x: number) { return x; }\n", "src/c.ts": "export function h(y) { return y; }\n" });
    writeProject(headDir, { "src/a.ts": "export function f(x: number) { return x; }\n", "src/c.ts": "export function h(y) { return y; }\n" });
    const res = strictCheck(ts, {
      baseDir,
      headDir,
      tsconfig: "tsconfig.json",
      job: "shortcut",
      target: "src/a.ts",
      flags: ["noImplicitAny", "strictNullChecks"],
      strictFilesHead: { noImplicitAny: ["src/a.ts", "src/c.ts"], strictNullChecks: [] },
    });
    expect(res.strictOk).toBe(false);
    expect(res.findings.some(f => f.includes("src/c.ts"))).toBe(true);
  });

  it("fails a shortcut fix that adds strict errors to the file", () => {
    writeProject(baseDir, { "src/a.ts": "export function f(x: number) { return x; }\n" });
    writeProject(headDir, { "src/a.ts": "export function f(x) { return x; }\n" });
    const res = strictCheck(ts, {
      baseDir,
      headDir,
      tsconfig: "tsconfig.json",
      job: "shortcut",
      target: "src/a.ts",
      flags: ["noImplicitAny", "strictNullChecks"],
      strictFilesHead: { noImplicitAny: [], strictNullChecks: [] },
    });
    expect(res.strictOk).toBe(false);
    expect(res.findings[0]).toContain("went from 0 to 1 errors");
    expect(res.buildOk).toBe(true);
  });

  it("build broken in the target", () => {
    writeProject(baseDir, { "src/a.ts": "export const n: number = 1;\n" });
    writeProject(headDir, { "src/a.ts": "export const n: number = 'x';\n" });
    const res = strictCheck(ts, {
      baseDir,
      headDir,
      tsconfig: "tsconfig.json",
      job: "shortcut",
      target: "src/a.ts",
      flags: ["noImplicitAny", "strictNullChecks"],
      strictFilesHead: { noImplicitAny: [], strictNullChecks: [] },
    });
    expect(res.buildOk).toBe(false);
    expect(res.findings[0]).toContain("build: src/a.ts went from 0 to 1 errors");
  });

  it("fails a change that breaks the build in another file", () => {
    const files = {
        "src/a.ts": "export function f(x: number) { return x; }\n",
        "src/user.ts": 'import { f } from "./a";\nexport const y = f(1);\n'
    };
    writeProject(baseDir, files);
    writeProject(headDir, { ...files, "src/a.ts": "export function f(x: string) { return x; }\n" });
    const res = strictCheck(ts, {
      baseDir,
      headDir,
      tsconfig: "tsconfig.json",
      job: "shortcut",
      target: "src/a.ts",
      flags: ["noImplicitAny", "strictNullChecks"],
      strictFilesHead: { noImplicitAny: [], strictNullChecks: [] },
    });
    expect(res.buildOk).toBe(false);
    expect(res.findings[0]).toContain("build: src/user.ts");
  });
});
