import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import { parseBlameTimes, surveyShortcuts } from "../../src/survey/shortcuts.js";
import { git } from "../../src/git/worktree.js";

describe("shortcuts survey", { timeout: 60000 }, () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-shortcuts-"));
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("parses git blame porcelain output into line-to-timestamp map", () => {
    const shaA = "a".repeat(40);
    const shaB = "b".repeat(40);
    const porcelain = [
      `${shaA} 1 1 1`,
      `author-time 1767225600`,
      `\tconst a = 1;`,
      `${shaB} 1 2 1`,
      `author-time 1780000000`,
      `\texport const b = a;`,
      `${shaA} 3 3`,
      `\t// comment`,
    ].join("\n");

    const map = parseBlameTimes(porcelain);
    expect(map.get(1)).toBe(1767225600);
    expect(map.get(2)).toBe(1780000000);
    expect(map.get(3)).toBe(1767225600);
  });

  it("surveys shortcuts with correct ages and ordering in git repo", async () => {
    const dir = path.join(tmp, "repo");
    fs.mkdirSync(dir, { recursive: true });
    await git(dir, ["init", "-q"]);
    await git(dir, ["config", "user.name", "Test"]);
    await git(dir, ["config", "user.email", "test@example.com"]);

    const ident1 = { GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" };
    const ident2 = { GIT_AUTHOR_DATE: "2026-11-21T00:00:00Z", GIT_COMMITTER_DATE: "2026-11-21T00:00:00Z" };

    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/a.ts"), "const a: any = 1;\nexport const b = a;\n");
    fs.writeFileSync(path.join(dir, "src/clean.ts"), "export const c = 1;\n");
    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "-m", "init"], { env: ident1 });

    fs.writeFileSync(path.join(dir, "src/a.ts"), "const a: any = 1;\nexport const b = a as number;\n");
    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "-m", "update"], { env: ident2 });

    const tsm = loadTypeScript(process.cwd()).ts;
    const now = Date.parse("2026-12-01T00:00:00Z");

    const result = await surveyShortcuts(tsm, dir, ["src/clean.ts", "src/a.ts"], now);
    expect(result).toHaveLength(1);
    expect(result[0].path).toBe("src/a.ts");
    expect(result[0].shortcuts).toHaveLength(2);
    expect(result[0].shortcuts[0]).toMatchObject({ kind: "plainCast", line: 2, ageDays: 10 });
    expect(result[0].shortcuts[1]).toMatchObject({ kind: "anyKeyword", line: 1, ageDays: 334 });
  });
});
