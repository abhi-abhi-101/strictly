import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { git, addWorktree, resetWorktree, stageAndWriteTree } from "../../src/git/worktree.js";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import { freshItem, putTree, surveyDeps, proveDeps, type Target } from "../../src/crew/target.js";
import type { WorkItem } from "../../src/types.js";

describe("target", { timeout: 120000 }, () => {
  let root: string;
  let repo: string;
  let baseSha: string;
  let target: Target;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-target-"));
    repo = path.join(root, "target");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    await git(repo, ["init", "-q"]);
    await git(repo, ["config", "user.name", "t"]);
    await git(repo, ["config", "user.email", "t@example.com"]);
    fs.writeFileSync(path.join(repo, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "nodenext",
        moduleResolution: "nodenext",
        rootDir: "./src",
        outDir: "./dist",
        strict: false,
        types: [],
        skipLibCheck: true
      },
      include: ["src/**/*"]
    }, null, 2));
    fs.writeFileSync(path.join(repo, "src", "util.ts"), "export function id(v) { return v; }\n");
    fs.writeFileSync(path.join(repo, "src", "clean.ts"), "export const c = 1;\n");
    fs.writeFileSync(path.join(repo, "src", "skip.ts"), "// @ts-ignore\nexport const s = 1;\n");
    fs.writeFileSync(path.join(repo, "strict-files.json"), "{\"noImplicitAny\": [], \"strictNullChecks\": []}\n");
    await git(repo, ["add", "."]);
    await git(repo, ["commit", "-q", "-m", "init"]);
    baseSha = await git(repo, ["rev-parse", "HEAD"]);
    target = {
      ts: loadTypeScript(process.cwd()).ts,
      baseWt: await addWorktree(repo, "night-base", baseSha),
      itemWt: await addWorktree(repo, "night-item", baseSha),
      tsconfig: "tsconfig.json",
      flags: ["noImplicitAny"],
      maxPlainCasts: 3
    };
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const util: WorkItem = {
    id: "ratchet:noImplicitAny:src/util.ts",
    job: "ratchet",
    flag: "noImplicitAny",
    path: "src/util.ts",
    strictErrors: {},
    shortcuts: [],
    sonarIssues: []
  };

  async function typedTree(): Promise<string> {
    fs.writeFileSync(path.join(target.itemWt, "src", "util.ts"), "export function id(v: number) { return v; }\n");
    fs.writeFileSync(path.join(target.itemWt, "strict-files.json"), "{\"noImplicitAny\": [\"src/util.ts\"], \"strictNullChecks\": []}\n");
    return await stageAndWriteTree(target.itemWt);
  }

  it("brings a saved tree back into a worktree", async () => {
    fs.writeFileSync(path.join(target.itemWt, "src", "extra.ts"), "export const e = 2;\n");
    const tree = await typedTree();
    await resetWorktree(target.itemWt, baseSha);
    expect(fs.existsSync(path.join(target.itemWt, "src", "extra.ts"))).toBe(false);
    const changed = await putTree(target.itemWt, baseSha, tree);
    expect(changed.sort()).toEqual(["src/extra.ts", "src/util.ts", "strict-files.json"].sort());
    expect(fs.readFileSync(path.join(target.itemWt, "src", "util.ts"), "utf-8")).toBe("export function id(v: number) { return v; }\n");
    expect(fs.existsSync(path.join(target.itemWt, "src", "extra.ts"))).toBe(true);
  });

  it("surveys a ratchet item again at the commit it starts from", async () => {
    const deps = surveyDeps(target, async () => baseSha, () => Date.now());
    expect(await deps.baseSha()).toBe(baseSha);
    const fresh = await deps.surveyItem(util, baseSha);
    expect(fresh?.strictErrors).toEqual({ TS7006: 1 });
    expect(fresh?.diagnostics?.length).toBe(1);
  });

  it("finds nothing left to fix in a clean file", async () => {
    const fresh = await freshItem(target, { ...util, id: "ratchet:noImplicitAny:src/clean.ts", path: "src/clean.ts" }, Date.now());
    expect(fresh).toBeUndefined();
  });

  it("finds the shortcuts of a shortcut item again", async () => {
    const fresh = await freshItem(target, { id: "shortcut:src/skip.ts", job: "shortcut", path: "src/skip.ts", strictErrors: {}, shortcuts: [], sonarIssues: [] }, Date.now());
    expect(fresh?.shortcuts?.length).toBe(1);
    expect(fresh?.shortcuts?.[0]?.kind).toBe("tsIgnore");
    expect(fresh?.shortcuts?.[0]?.line).toBe(1);
  });

  it("leaves items of other jobs as they are", async () => {
    const item: WorkItem = { id: "sonar:src/util.ts", job: "sonar", path: "src/util.ts", strictErrors: {}, shortcuts: [], sonarIssues: [] };
    const fresh = await freshItem(target, item, Date.now());
    expect(fresh).toEqual(item);
  });

  it("proves a saved tree against its base and gives the card facts", async () => {
    const tree = await typedTree();
    await resetWorktree(target.itemWt, baseSha);
    const result = await proveDeps(target).prove({ item: util, baseSha, tree });
    expect(result.view.tier).toBe("A");
    expect(result.facts.strict).toEqual([{ flag: "noImplicitAny", before: 1, after: 0 }]);
    expect(result.facts.changedFiles.sort()).toEqual(["src/util.ts", "strict-files.json"].sort());
    expect(result.facts.js.changed).toBe(false);
  });
});
