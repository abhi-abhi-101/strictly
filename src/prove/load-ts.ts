import { createRequire } from "node:module";
import path from "node:path";
import type ts from "typescript";

export type TsModule = typeof ts;

export class TypeScriptNotFoundError extends Error {
  constructor(readonly repoDir: string, cause?: unknown) {
    super(`TypeScript was not found from ${repoDir}; run npm ci in the target first`, { cause });
    this.name = "TypeScriptNotFoundError";
  }
}

function isTypeScript(m: unknown): m is TsModule {
  return (
    typeof m === "object" &&
    m !== null &&
    "version" in m &&
    typeof (m as { version: unknown }).version === "string" &&
    "createProgram" in m &&
    typeof (m as { createProgram: unknown }).createProgram === "function"
  );
}

const cache = new Map<string, { ts: TsModule; version: string }>();

/**
 * The Prover uses the target's own compiler.
 * Node resolution walks up parent folders, so a worktree under <clone>/.strictly/wt/<name> resolves the clone's typescript.
 */
export function loadTypeScript(repoDir: string): { ts: TsModule; version: string } {
  const key = path.resolve(repoDir);
  const cached = cache.get(key);
  if (cached) {
    return cached;
  }

  const req = createRequire(path.join(key, "package.json"));
  let mod: unknown;
  try {
    mod = req("typescript");
  } catch (e) {
    throw new TypeScriptNotFoundError(key, e);
  }

  if (!isTypeScript(mod)) {
    throw new TypeScriptNotFoundError(key);
  }

  const result = { ts: mod, version: mod.version };
  cache.set(key, result);
  return result;
}
