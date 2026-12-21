import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { git, addWorktree, ensureClone, stageAndWriteTree, changedPaths, commitTree, treeOf, pushBranch, remoteBranchSha } from "../../src/git/worktree.js";

describe("commits and pushes", { timeout: 30000 }, () => {
  let tmp: string;
  let remote: string;
  let seed: string;
  let clone: string;
  let wt: string;
  let sha: string;
  const author = { name: "Strictly crew", email: "crew@example.com" };
  const date = "2026-12-21T16:00:00+05:30";
  const ident = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-git-"));
    remote = path.join(tmp, "remote");
    seed = path.join(tmp, "seed");
    clone = path.join(tmp, "clone");

    await git(tmp, ["init", "--bare", "-b", "main", "remote"]);
    await git(tmp, ["init", "-b", "main", "seed"]);
    fs.writeFileSync(path.join(seed, "a.ts"), "export const a = 1;\n");
    await git(seed, ["add", "-A"]);
    await git(seed, ["commit", "-m", "init"], { env: ident });
    await git(seed, ["remote", "add", "origin", remote]);
    await git(seed, ["push", "origin", "main"]);

    await ensureClone(clone, remote);
    sha = await git(seed, ["rev-parse", "HEAD"]);
    wt = await addWorktree(clone, "item1", sha);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("stages the worktree without the Tirion folder and lists the changed paths, renames included", async () => {
    fs.writeFileSync(path.join(wt, "a.ts"), "export const a: number = 1;\n");
    fs.mkdirSync(path.join(wt, "lib"), { recursive: true });
    fs.writeFileSync(path.join(wt, "lib/b.ts"), "export const b = 2;\n");
    const tirionPath = path.join(wt, ".tirion");
    fs.mkdirSync(tirionPath, { recursive: true });
    fs.writeFileSync(path.join(tirionPath, "state.json"), "{}");

    const tree = await stageAndWriteTree(wt);
    const paths = await changedPaths(wt, sha, tree);
    expect(paths).toEqual(["a.ts", "lib/b.ts"]);

    fs.renameSync(path.join(wt, "a.ts"), path.join(wt, "c.ts"));
    const tree2 = await stageAndWriteTree(wt);
    const paths2 = await changedPaths(wt, sha, tree2);
    expect(paths2).toEqual(["a.ts", "c.ts", "lib/b.ts"]);
  });

  it("writes the same commit again for the same input and refuses an empty message", async () => {
    const tree = await stageAndWriteTree(wt);
    const commit = await commitTree(wt, tree, sha, "Fix types in a.ts\n\nTirion-Session: sess_test\n", author, date);
    const show = await git(clone, ["cat-file", "-p", commit]);
    expect(show).toContain("tree " + tree);
    expect(show).toContain("parent " + sha);
    expect(show).toContain("author Strictly crew <crew@example.com>");
    expect(show).toContain("committer Strictly crew <crew@example.com>");
    expect(show).toContain("Tirion-Session: sess_test");

    expect(await commitTree(wt, tree, sha, "Fix types in a.ts\n\nTirion-Session: sess_test\n", author, date)).toBe(commit);
    await expect(commitTree(wt, tree, sha, "  ", author, date)).rejects.toThrow();
    expect(await treeOf(clone, commit)).toBe(tree);
  });

  it("pushes new and fast-forward commits, refuses a diverged branch and reports a failed push", async () => {
    const tree = await stageAndWriteTree(wt);
    const commit = await commitTree(wt, tree, sha, "msg", author, date);
    const branch = "strictly/2026-12-21/shortcut/a-ts";

    expect(await pushBranch(wt, "origin", branch, commit)).toEqual({ ok: true });
    const remoteSha = await git(remote, ["rev-parse", "refs/heads/" + branch]);
    expect(remoteSha).toBe(commit);

    expect(await pushBranch(wt, "origin", branch, commit)).toEqual({ ok: true });

    const tree2 = await stageAndWriteTree(wt);
    const commit2 = await commitTree(wt, tree2, commit, "msg2", author, date);
    expect(await pushBranch(wt, "origin", branch, commit2)).toEqual({ ok: true });

    const commit3 = await commitTree(wt, tree, sha, "other", author, date);
    expect(await pushBranch(wt, "origin", branch, commit3)).toEqual({ ok: false, reason: "branch-diverged", detail: "remote branch is at " + commit2 });
    expect(await git(remote, ["rev-parse", "refs/heads/" + branch])).toBe(commit2);

    const failed = await pushBranch(wt, "nowhere", branch, commit3);
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.reason).toBe("push-failed");

    expect(await remoteBranchSha(wt, "origin", "strictly/none")).toBeUndefined();
  });

  it("refuses unsafe branch names, remotes that look like options and short commit names", async () => {
    await expect(pushBranch(wt, "origin", "-x", sha)).rejects.toThrow();
    await expect(pushBranch(wt, "origin", "a..b", sha)).rejects.toThrow();
    await expect(pushBranch(wt, "origin", "a/", sha)).rejects.toThrow();
    await expect(pushBranch(wt, "--receive-pack=x", "branch", sha)).rejects.toThrow();
    await expect(pushBranch(wt, "origin", "branch", "HEAD")).rejects.toThrow();
  });
});
