import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import { codeOf, surveyStrictErrors } from "../../src/survey/strict-errors.js";

const TSCONFIG = JSON.stringify({ compilerOptions: { strict: false, noImplicitAny: false, strictNullChecks: false, target: "ES2022", module: "nodenext", moduleResolution: "nodenext", rootDir: "./src", outDir: "./dist", declaration: true, types: [], skipLibCheck: true }, include: ["src/**/*"] });

describe("strict-errors survey", { timeout: 60000 }, () => {
  let dir: string;
  const tsm = loadTypeScript(process.cwd()).ts;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-strict-errors-"));
    fs.writeFileSync(path.join(dir, "tsconfig.json"), TSCONFIG);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/a.ts"), "export function f(x) { return x; }\n");
    fs.writeFileSync(path.join(dir, "src/b.ts"), "export const n: number = 1;\n");
    fs.writeFileSync(path.join(dir, "src/c.ts"), "export function g(s?: string) { return s.length; }\n");
    fs.writeFileSync(path.join(dir, "src/d.ts"), "export const s: string = 1;\n");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("reads the error code from a diagnostic line", () => {
    expect(codeOf("src/a.ts:1:17 TS7006 Parameter 'x' implicitly has an 'any' type.")).toBe("TS7006");
    expect(codeOf("no code here")).toBeUndefined();
  });

  it("surveys strict errors for specified flags excluding baseline errors", () => {
    const results = surveyStrictErrors(tsm, dir, "tsconfig.json", ["noImplicitAny", "strictNullChecks"]);
    expect(results).toHaveLength(2);
    expect(results[0].flag).toBe("noImplicitAny");
    expect(results[0].total).toBe(1);
    expect(results[0].files["src/a.ts"]).toBeDefined();
    expect(results[0].files["src/a.ts"].count).toBe(1);
    expect(results[0].files["src/a.ts"].codes).toEqual({ TS7006: 1 });
    expect(results[0].files["src/a.ts"].messages[0].startsWith("src/a.ts:1:")).toBe(true);
    expect(results[0].files["src/d.ts"]).toBeUndefined();

    expect(results[1].flag).toBe("strictNullChecks");
    expect(results[1].files["src/c.ts"]).toBeDefined();
    expect(results[1].files["src/c.ts"].count).toBe(1);
    expect(results[1].files["src/b.ts"]).toBeUndefined();
  });
});
