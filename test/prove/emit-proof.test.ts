import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { emitProof, countMarkers, outputKind } from "../../src/prove/emit-proof.js";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const { ts } = loadTypeScript(process.cwd());

function writeProject(dir: string, files: Record<string, string>, extra: Record<string, unknown> = {}) {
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
      ...extra,
    },
    include: ["src/**/*"],
  };
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify(tsconfig));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
}

describe("emit proof", { timeout: 60000 }, () => {
  let tmpDir: string;
  let baseDir: string;
  let headDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-emit-"));
    baseDir = path.join(tmpDir, "base");
    headDir = path.join(tmpDir, "head");
    fs.mkdirSync(baseDir);
    fs.mkdirSync(headDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true });
  });

  it("finds the same JavaScript and changed declarations for a type-only annotation", () => {
    writeProject(baseDir, { "src/a.ts": "export function f(x) { return x; }\n" });
    writeProject(headDir, { "src/a.ts": "export function f(x: number) { return x; }\n" });
    const proof = emitProof(ts, baseDir, headDir, "tsconfig.json");
    expect(proof.js.result).toBe("IDENTICAL");
    expect(proof.dts.result).toBe("CHANGED");
    expect(proof.dts.files).toEqual(["dist/a.d.ts"]);
    expect(proof.dts.diff).toContain("-export declare function f(x: any): any;");
    expect(proof.dts.diff).toContain("+export declare function f(x: number): number;");
  });

  it("finds no change when only a comment is added", () => {
    writeProject(baseDir, { "src/a.ts": "export const a = 1;\n" });
    writeProject(headDir, { "src/a.ts": "// explain\nexport const a = 1;\n" });
    const proof = emitProof(ts, baseDir, headDir, "tsconfig.json");
    expect(proof.ok).toBe(true);
    expect(proof.js.result).toBe("IDENTICAL");
    expect(proof.dts.result).toBe("IDENTICAL");
  });

  it("finds changed JavaScript when a runtime check is added", () => {
    writeProject(baseDir, { "src/a.ts": "export function f(x: number) { return x; }\n" });
    writeProject(headDir, { "src/a.ts": "export function f(x: number) { if (x < 0) throw new Error('neg'); return x; }\n" });
    const proof = emitProof(ts, baseDir, headDir, "tsconfig.json");
    expect(proof.js.result).toBe("CHANGED");
    expect(proof.js.files).toEqual(["dist/a.js"]);
    expect(proof.dts.result).toBe("IDENTICAL");
  });

  it("finds changed JavaScript when decorator metadata records a new type", () => {
    const extra = { experimentalDecorators: true, emitDecoratorMetadata: true };
    writeProject(baseDir, { "src/a.ts": "function Prop(): PropertyDecorator { return () => undefined; }\nexport class Dto { @Prop() name: any; }\n" }, extra);
    writeProject(headDir, { "src/a.ts": "function Prop(): PropertyDecorator { return () => undefined; }\nexport class Dto { @Prop() name: string; }\n" }, extra);
    const proof = emitProof(ts, baseDir, headDir, "tsconfig.json");
    expect(proof.js.result).toBe("CHANGED");
    expect(proof.dts.result).toBe("CHANGED");
  });

  it("counts a removed pure marker as a JavaScript change", () => {
    writeProject(baseDir, { "src/a.ts": "/*#__PURE__*/ Object.freeze({});\nexport const b = 1;\n" });
    writeProject(headDir, { "src/a.ts": "Object.freeze({});\nexport const b = 1;\n" });
    const proof = emitProof(ts, baseDir, headDir, "tsconfig.json");
    expect(proof.js.result).toBe("CHANGED");
    expect(proof.js.files).toEqual(["dist/a.js"]);
    expect(proof.js.diff).toContain("markers dist/a.js");
  });

  it("fails the proof when the head emits nothing because of an error", () => {
    writeProject(baseDir, { "src/a.ts": "export const n: number = 1;\n" }, { noEmitOnError: true });
    writeProject(headDir, { "src/a.ts": "export const n: number = 'x';\n" }, { noEmitOnError: true });
    const proof = emitProof(ts, baseDir, headDir, "tsconfig.json");
    expect(proof.ok).toBe(false);
    expect(proof.notes).toContain("emit skipped at head");
  });

  it("counts the bundler markers in the output", () => {
    const counts = countMarkers("/*#__PURE__*/ a(); /* @__PURE__ */ b(); import(/* webpackChunkName: 'x' */ 'y');");
    expect(counts).toEqual({ "#__PURE__": 1, "@__PURE__": 1, webpackChunkName: 1, "@vite-ignore": 0 });
  });

  it("sorts output files into JavaScript, declarations and other", () => {
    expect(outputKind("dist/a.d.ts")).toBe("dts");
    expect(outputKind("dist/a.js")).toBe("js");
    expect(outputKind("dist/a.d.mts")).toBe("dts");
    expect(outputKind("dist/tsconfig.tsbuildinfo")).toBe("other");
  });

  it("cuts a long diff at 200 lines", () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 300; i++) files[`src/a${i}.ts`] = `export const v${i} = ${i};\n`;
    writeProject(baseDir, files);
    const headFiles: Record<string, string> = {};
    for (let i = 0; i < 300; i++) headFiles[`src/a${i}.ts`] = `export const v${i} = ${i + 1};\n`;
    writeProject(headDir, headFiles);
    const proof = emitProof(ts, baseDir, headDir, "tsconfig.json");
    expect(proof.js.result).toBe("CHANGED");
    const diffLines = proof.js.diff.split("\n");
    expect(diffLines[diffLines.length - 1]).toBe("... diff cut at 200 lines");
    expect(diffLines.length).toBeLessThanOrEqual(201);
  });
});
