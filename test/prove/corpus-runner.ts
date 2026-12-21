import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { prove } from "../../src/prove/prover.js";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import type { CorpusCase } from "./cases.js";

export const BASE_STRICT = '{"noImplicitAny": [], "strictNullChecks": []}';
export const BASE_OPTIONS = { 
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
  skipLibCheck: true 
};

export function runCase(c: CorpusCase): { tier: string; reasons: string[]; findings: string[] } {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-corpus-"));
  const base = path.join(tmp, "base");
  const head = path.join(tmp, "head");

  fs.mkdirSync(base, { recursive: true });
  fs.mkdirSync(head, { recursive: true });

  const tsconfig = JSON.stringify({ 
    compilerOptions: { ...BASE_OPTIONS, ...(c.options ?? {}) }, 
    include: ["src/**/*"] 
  });
  
  const headStrict = c.strictFilesHead ?? (
    c.job === "ratchet" ? JSON.stringify({ 
      noImplicitAny: c.flag === "noImplicitAny" ? ["src/target.ts"] : [], 
      strictNullChecks: c.flag === "strictNullChecks" ? ["src/target.ts"] : [] 
    }) : BASE_STRICT
  );

  // Write files
  const writeFiles = (dir: string, content: string, strictFiles: string) => {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "tsconfig.json"), tsconfig);
    fs.writeFileSync(path.join(dir, "strict-files.json"), strictFiles);
    fs.writeFileSync(path.join(dir, "src/target.ts"), content);
    if (c.shared) {
      for (const [p, cont] of Object.entries(c.shared)) {
        fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
        fs.writeFileSync(path.join(dir, p), cont);
      }
    }
  };

  writeFiles(base, c.before, BASE_STRICT);
  writeFiles(head, c.after, headStrict);
  if (c.headOnly) {
    for (const [p, cont] of Object.entries(c.headOnly)) {
      fs.mkdirSync(path.dirname(path.join(head, p)), { recursive: true });
      fs.writeFileSync(path.join(head, p), cont);
    }
  }

  const changed = ["src/target.ts"];
  if (headStrict !== BASE_STRICT) changed.push("strict-files.json");
  if (c.headOnly) changed.push(...Object.keys(c.headOnly));
  changed.sort();

  try {
    const { ts } = loadTypeScript(process.cwd());
    const proof = prove(ts, { job: c.job, flag: c.flag, path: "src/target.ts" }, base, head, changed, { 
      tsconfig: "tsconfig.json", 
      flags: ["noImplicitAny", "strictNullChecks"], 
      maxPlainCastsForTierA: 3 
    });
    
    if (proof.kind !== "full") throw new Error("expected a full proof");
    
    return { tier: proof.result.tier, reasons: proof.reasons, findings: proof.result.findings };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
