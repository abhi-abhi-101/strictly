import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { prove } from "../../src/prove/prover.js";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import type { ProveOptions } from "../../src/prove/prover.js";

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
  fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify(tsconfig));
  for (const [name, content] of Object.entries(files)) {
    const p = path.join(dir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
}

describe("prover", { timeout: 60000 }, () => {
  let tmpDir: string;
  let baseDir: string;
  let headDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-prover-"));
    baseDir = path.join(tmpDir, "base");
    headDir = path.join(tmpDir, "head");
    fs.mkdirSync(baseDir);
    fs.mkdirSync(headDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true });
  });

  const opts: ProveOptions = { tsconfig: "tsconfig.json", flags: ["noImplicitAny", "strictNullChecks"], maxPlainCastsForTierA: 3 };
  const sf = '{"noImplicitAny": [], "strictNullChecks": []}';

  it("gives tier A to a ratchet fix that changes types only", () => {
    writeProject(baseDir, { "src/a.ts": "function f(x) { return x; }\nexport function g(): number { return f(1); }\n", "strict-files.json": sf });
    writeProject(headDir, { "src/a.ts": "function f(x: number) { return x; }\nexport function g(): number { return f(1); }\n", "strict-files.json": '{"noImplicitAny": ["src/a.ts"], "strictNullChecks": []}' });
    const proof = prove(ts, { job: "ratchet", flag: "noImplicitAny", path: "src/a.ts" }, baseDir, headDir, ["src/a.ts", "strict-files.json"], opts);
    if (proof.kind !== "full") throw new Error("expected a full proof");
    expect(proof.result.tier).toBe("A");
    expect(proof.reasons).toEqual([]);
    expect(proof.result.js).toBe("IDENTICAL");
    expect(proof.result.dts).toBe("IDENTICAL");
  });

  it("Ratchet tier A with quick: true", () => {
    writeProject(baseDir, { "src/a.ts": "function f(x) { return x; }\nexport function g(): number { return f(1); }\n", "strict-files.json": sf });
    writeProject(headDir, { "src/a.ts": "function f(x: number) { return x; }\nexport function g(): number { return f(1); }\n", "strict-files.json": '{"noImplicitAny": ["src/a.ts"], "strictNullChecks": []}' });
    const proof = prove(ts, { job: "ratchet", flag: "noImplicitAny", path: "src/a.ts" }, baseDir, headDir, ["src/a.ts", "strict-files.json"], { ...opts, quick: true });
    if (proof.kind !== "quick") throw new Error("expected a quick proof");
    expect(proof.ok).toBe(true);
  });

  it("Exported signature gives tier B", () => {
    writeProject(baseDir, { "src/a.ts": "export function f(x) { return x; }\n", "strict-files.json": sf });
    writeProject(headDir, { "src/a.ts": "export function f(x: number) { return x; }\n", "strict-files.json": '{"noImplicitAny": ["src/a.ts"], "strictNullChecks": []}' });
    const proof = prove(ts, { job: "ratchet", flag: "noImplicitAny", path: "src/a.ts" }, baseDir, headDir, ["src/a.ts", "strict-files.json"], opts);
    if (proof.kind !== "full") throw new Error("expected a full proof");
    expect(proof.result.tier).toBe("B");
    expect(proof.reasons).toEqual(["declaration output changed"]);
  });

  it("blocks a fix that adds an any and skips the emit proof", () => {
    writeProject(baseDir, { "src/a.ts": "function f(x) { return x; }\nexport function g(): number { return f(1); }\n", "strict-files.json": sf });
    writeProject(headDir, { "src/a.ts": "function f(x: any) { return x; }\nexport function g(): number { return f(1); }\n", "strict-files.json": '{"noImplicitAny": ["src/a.ts"], "strictNullChecks": []}' });
    const proof = prove(ts, { job: "ratchet", flag: "noImplicitAny", path: "src/a.ts" }, baseDir, headDir, ["src/a.ts", "strict-files.json"], opts);
    if (proof.kind !== "full") throw new Error("expected a full proof");
    expect(proof.result.tier).toBe("BLOCKED");
    expect(proof.result.guard.anyKeyword).toBe(1);
    expect(proof.result.findings).toContain("new any: 0 -> 1");
    expect(proof.result.findings).toContain("emit proof skipped because the item is blocked");
  });

  it("blocks a change outside the item file and the ratchet list", () => {
    writeProject(baseDir, { "src/a.ts": "function f(x) { return x; }\n", "strict-files.json": sf });
    writeProject(headDir, { "src/a.ts": "function f(x: number) { return x; }\n", "strict-files.json": sf });
    const proof = prove(ts, { job: "ratchet", flag: "noImplicitAny", path: "src/a.ts" }, baseDir, headDir, ["src/a.ts", "strict-files.json", "package.json"], opts);
    if (proof.kind !== "full") throw new Error("expected a full proof");
    expect(proof.result.tier).toBe("BLOCKED");
    expect(proof.reasons).toContain("scope violated");
  });

  it("blocks a change that deletes the target file", () => {
    writeProject(baseDir, { "src/a.ts": "function f(x) { return x; }\n", "strict-files.json": sf });
    writeProject(headDir, { "src/other.ts": "export const z = 1;\n", "strict-files.json": sf });
    const proof = prove(ts, { job: "shortcut", path: "src/a.ts" }, baseDir, headDir, ["src/a.ts"], opts);
    if (proof.kind !== "full") throw new Error("expected a full proof");
    expect(proof.result.tier).toBe("BLOCKED");
    expect(proof.result.findings).toContain("the target file was deleted");
  });
});
