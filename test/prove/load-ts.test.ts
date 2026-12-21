import { describe, it, expect } from "vitest";
import { loadTypeScript, TypeScriptNotFoundError } from "../../src/prove/load-ts.js";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

describe("loadTypeScript", () => {
  it("loads typescript from the current directory", () => {
    const { version } = loadTypeScript(process.cwd());
    expect(version).toBe("6.0.3");
  });

  it("throws TypeScriptNotFoundError for a non-existent directory", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-ts-"));
    try {
      expect(() => loadTypeScript(tmpDir)).toThrow(TypeScriptNotFoundError);
    } finally {
      fs.rmSync(tmpDir, { recursive: true });
    }
  });
});
