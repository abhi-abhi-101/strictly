import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { git, addWorktree, resetWorktree, removeWorktree, fetchBase, ensureClone, branchName, assertSha, worktreePath } from "../../src/git/worktree.js";

describe("worktree", { timeout: 30000 }, () => {
  let tmp: string;
  let remote: string;
  let seed: string;
  const ident = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-git-"));
    remote = path.join(tmp, "remote");
    seed = path.join(tmp, "seed");

    await git(tmp, ["init", "--bare", "-b", "main", "remote"]);
    await git(tmp, ["init", "-b", "main", "seed"]);
    fs.writeFileSync(path.join(seed, "a.ts"), "export const a = 1;\n");
    await git(seed, ["add", "-A"]);
    await git(seed, ["commit", "-m", "init"], { env: ident });
    await git(seed, ["remote", "add", "origin", remote]);
    await git(seed, ["push", "origin", "main"]);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("clones once, reuses the clone and refuses one with another remote", async () => {
    const clone = path.join(tmp, "clone");
    await ensureClone(clone, remote);
    expect(fs.existsSync(path.join(clone, ".git"))).toBe(true);
    await ensureClone(clone, remote);
    await expect(ensureClone(clone, "file:///other")).rejects.toThrow();
  });

  it("fetches the newest base commit and refuses a branch that looks like an option", async () => {
    const clone = path.join(tmp, "clone");
    await ensureClone(clone, remote);
    const sha = await git(seed, ["rev-parse", "HEAD"]);
    expect(await fetchBase(clone, "main")).toBe(sha);

    fs.writeFileSync(path.join(seed, "b.ts"), "export const b = 2;\n");
    await git(seed, ["add", "-A"]);
    await git(seed, ["commit", "-m", "update"], { env: ident });
    await git(seed, ["push", "origin", "main"]);

    const newSha = await git(seed, ["rev-parse", "HEAD"]);
    expect(await fetchBase(clone, "main")).toBe(newSha);
    await expect(fetchBase(clone, "--upload-pack=x")).rejects.toThrow();
  });

  it("adds a worktree at the base, writes the excludes once and reuses a half-made folder", async () => {
    const clone = path.join(tmp, "clone");
    await ensureClone(clone, remote);
    const sha = await git(seed, ["rev-parse", "HEAD"]);

    const wt = await addWorktree(clone, "item1", sha);
    expect(fs.existsSync(path.join(wt, "a.ts"))).toBe(true);

    const exclude = fs.readFileSync(path.join(clone, ".git/info/exclude"), "utf-8");
    expect(exclude).toContain(".strictly/");
    expect(exclude).toContain(".tirion/");
    expect(exclude.split(".strictly/").length).toBe(2);

    await addWorktree(clone, "item2", sha);
    const exclude2 = fs.readFileSync(path.join(clone, ".git/info/exclude"), "utf-8");
    expect(exclude2.split(".strictly/").length).toBe(2);

    fs.writeFileSync(path.join(wt, "a.ts"), "changed");
    await addWorktree(clone, "item1", sha);
    expect(fs.readFileSync(path.join(wt, "a.ts"), "utf-8")).toBe("export const a = 1;\n");

    const item3 = worktreePath(clone, "item3");
    fs.mkdirSync(item3, { recursive: true });
    const wt3 = await addWorktree(clone, "item3", sha);
    expect(wt3).toBe(item3);
    expect(fs.existsSync(path.join(wt3, "a.ts"))).toBe(true);

    const stateFile = path.join(wt, ".tirion/state.json");
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, "{}");
    expect(await git(clone, ["status", "--porcelain"])).toBe("");
  });

  it("resets a worktree to its base, keeps ignored files and refuses folders that are not worktrees", async () => {
    const clone = path.join(tmp, "clone");
    await ensureClone(clone, remote);
    const sha = await git(seed, ["rev-parse", "HEAD"]);
    const wt = await addWorktree(clone, "item1", sha);

    fs.writeFileSync(path.join(wt, "a.ts"), "changed");
    fs.writeFileSync(path.join(wt, "new.ts"), "new");
    const stateFile = path.join(wt, ".tirion/state.json");
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, "{}");

    await resetWorktree(wt, sha);
    expect(fs.readFileSync(path.join(wt, "a.ts"), "utf-8")).toBe("export const a = 1;\n");
    expect(fs.existsSync(path.join(wt, "new.ts"))).toBe(false);
    expect(fs.existsSync(stateFile)).toBe(true);

    await expect(resetWorktree(clone, sha)).rejects.toThrow();
    expect(fs.readFileSync(path.join(clone, "a.ts"), "utf-8")).toBe("export const a = 1;\n");
    const plain = path.join(clone, ".strictly/wt/plain");
    fs.mkdirSync(plain, { recursive: true });
    await expect(resetWorktree(plain, sha)).rejects.toThrow();
    expect(fs.readFileSync(path.join(clone, "a.ts"), "utf-8")).toBe("export const a = 1;\n");
  });

  it("removes the worktree folder and its git entry", async () => {
    const clone = path.join(tmp, "clone");
    await ensureClone(clone, remote);
    const sha = await git(seed, ["rev-parse", "HEAD"]);
    await addWorktree(clone, "item1", sha);
    await removeWorktree(clone, "item1");
    expect(fs.existsSync(path.join(clone, ".strictly/wt/item1"))).toBe(false);
    const list = await git(clone, ["worktree", "list"]);
    expect(list).not.toContain("item1");
  });

  it("builds safe, short and stable branch names from the night and the item", () => {
    expect(branchName("2026-12-21", { job: "ratchet", flag: "noImplicitAny", path: "lib/services/swagger-explorer.ts" }))
      .toBe("strictly/2026-12-21/ratchet-noImplicitAny/lib-services-swagger-explorer-ts");
    expect(() => branchName("21-12-2026", { job: "x", path: "y" })).toThrow();

    const longPath = "src/" + "a".repeat(296);
    const name1 = branchName("2026-12-21", { job: "ratchet", path: longPath });
    expect(name1.length).toBeLessThanOrEqual(100);
    expect(name1).toMatch(/-[0-9a-f]{8}$/);
    expect(branchName("2026-12-21", { job: "ratchet", path: longPath })).toBe(name1);

    const longPathDiff = "src/" + "a".repeat(295) + "b";
    expect(branchName("2026-12-21", { job: "ratchet", path: longPathDiff })).not.toBe(name1);

    const emptyName = branchName("2026-12-21", { job: "shortcut", path: "///" });
    expect(emptyName).toMatch(/^strictly\/2026-12-21\/shortcut\/[0-9a-f]{8}$/);
    expect(emptyName).toMatch(/^[A-Za-z0-9_/-]+$/);
  });

  it("accepts only full lowercase commit hashes", () => {
    const valid = "a".repeat(40);
    expect(() => assertSha(valid)).not.toThrow();
    expect(() => assertSha("--help")).toThrow();
    expect(() => assertSha("HEAD")).toThrow();
    expect(() => assertSha("A".repeat(40))).toThrow();
  });
});
