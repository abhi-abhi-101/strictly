import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { git, addWorktree, stageAndWriteTree } from "../../src/git/worktree.js";
import { Ledger } from "../../src/ledger/ledger.js";
import { openOrUpdatePr, commitMessage, type PrContext } from "../../src/gate/pull-request.js";
import type { GitHubClient, PullRequest } from "../../src/github/client.js";
import type { WorkItem } from "../../src/types.js";

type FakeGitHub = Pick<GitHubClient, "findPrByHead" | "createPr" | "updateIssue" | "addLabels"> & {
  prs: PullRequest[];
  created: { title: string; head: string; base: string; body: string }[];
  labels: { n: number; labels: string[] }[];
  bodies: { n: number; body: string }[];
};

function fakeGitHub(): FakeGitHub {
  const github: FakeGitHub = {
    prs: [],
    created: [],
    labels: [],
    bodies: [],
    async findPrByHead(branch: string) {
      return github.prs.find((pr) => pr.head.ref === branch);
    },
    async createPr(input) {
      github.created.push(input);
      const number = 100 + github.prs.length;
      const pr: PullRequest = {
        number,
        state: "open",
        title: input.title,
        html_url: "https://github.test/pull/" + number,
        head: { ref: input.head, sha: "0".repeat(40) },
        base: { ref: input.base },
      };
      github.prs.push(pr);
      return pr;
    },
    async updateIssue(n, input) {
      github.bodies.push({ n, body: input.body ?? "" });
      return { number: n, title: "t", html_url: "u", state: "open" };
    },
    async addLabels(n, labels) {
      github.labels.push({ n, labels });
    },
  };
  return github;
}

describe("pull request", { timeout: 60000 }, () => {
  let root: string;
  let repo: string;
  let remote: string;
  let wt: string;
  let baseSha: string;
  let ledger: Ledger;
  let github: FakeGitHub;
  let ctx: PrContext;

  const ident = {
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const item: WorkItem = {
    id: "ratchet:noImplicitAny:lib/a.ts",
    job: "ratchet",
    flag: "noImplicitAny",
    path: "lib/a.ts",
    strictErrors: {},
    shortcuts: [],
    sonarIssues: [],
  };

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-pr-"));
    remote = path.join(root, "remote.git");
    repo = path.join(root, "repo");
    await git(root, ["init", "-q", "--bare", "-b", "main", "remote.git"]);
    await git(root, ["init", "-q", "-b", "main", "repo"]);
    fs.mkdirSync(path.join(repo, "lib"));
    fs.writeFileSync(path.join(repo, "lib/a.ts"), "export const a = 1;\n");
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-q", "-m", "init"], { env: ident });
    await git(repo, ["remote", "add", "origin", remote]);
    await git(repo, ["push", "-q", "origin", "main"]);
    baseSha = await git(repo, ["rev-parse", "HEAD"]);
    wt = await addWorktree(repo, "item1", baseSha);
    ledger = Ledger.open(path.join(root, "state", "ledger.db"));
    github = fakeGitHub();
    ctx = {
      ledger,
      github,
      night: "2026-12-22",
      remote: "origin",
      baseBranch: "main",
      author: { name: "Strictly crew", email: "crew@example.com" },
      commitDate: "2026-12-22T21:00:00+05:30",
    };
  });

  afterEach(() => {
    ledger.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function treeFor(text: string): Promise<string> {
    fs.writeFileSync(path.join(wt, "lib/a.ts"), text);
    return await stageAndWriteTree(wt);
  }

  it("writes the commit message with the session, item and night lines", () => {
    expect(commitMessage("2026-12-22", item, "Typed a.", ["sess_1"])).toBe(
      "strictly(ratchet): lib/a.ts\n\nTyped a.\n\nTirion-Session: sess_1\nStrictly-Item: ratchet:noImplicitAny:lib/a.ts\nStrictly-Night: 2026-12-22\n"
    );
    expect(commitMessage("2026-12-22", item, "", ["sess_1"])).toContain("\n\nFix proved by the crew.\n\n");
  });

  it("opens a pull request with the card, the labels and the session in the commit", async () => {
    const tree = await treeFor("export const a: number = 1;\n");
    const result = await openOrUpdatePr(ctx, {
      item,
      worktree: wt,
      tree,
      parentSha: baseSha,
      round: 0,
      tier: "A",
      sessionIds: ["sess_1"],
      summary: "Typed a.",
      card: "card one",
    });
    expect(result.created).toBe(true);
    expect(result.prNumber).toBe(100);
    const remoteRef = await git(repo, ["ls-remote", remote, "refs/heads/" + result.branch]);
    expect(remoteRef).toContain(result.headSha);
    expect(github.created.map((entry) => entry.body)).toEqual(["card one"]);
    expect(github.labels).toEqual([{ n: 100, labels: ["strictly", "tier-a"] }]);
    expect(github.bodies).toEqual([]);
    const log = await git(repo, ["log", "-1", "--format=%B", result.headSha]);
    expect(log).toContain("Tirion-Session: sess_1");
  });

  it("reuses the same commit and pull request when run again after a crash", async () => {
    const tree = await treeFor("export const a: number = 1;\n");
    const call1 = await openOrUpdatePr(ctx, {
      item,
      worktree: wt,
      tree,
      parentSha: baseSha,
      round: 0,
      tier: "A",
      sessionIds: ["sess_1"],
      summary: "Typed a.",
      card: "card one",
    });
    const call2 = await openOrUpdatePr(ctx, {
      item,
      worktree: wt,
      tree,
      parentSha: baseSha,
      round: 0,
      tier: "A",
      sessionIds: ["sess_1"],
      summary: "Typed a.",
      card: "card one",
    });
    expect(call2.headSha).toBe(call1.headSha);
    expect(call2.created).toBe(false);
    expect(github.prs.length).toBe(1);
    expect(github.bodies).toEqual([{ n: 100, body: "card one" }]);
  });

  it("adds a repair round on top of the first head and refreshes the description", async () => {
    const tree1 = await treeFor("export const a: number = 1;\n");
    const first = await openOrUpdatePr(ctx, {
      item,
      worktree: wt,
      tree: tree1,
      parentSha: baseSha,
      round: 0,
      tier: "A",
      sessionIds: ["sess_1"],
      summary: "Typed a.",
      card: "card one",
    });
    const tree2 = await treeFor("export const a: number = 2;\n");
    const second = await openOrUpdatePr(ctx, {
      item,
      worktree: wt,
      tree: tree2,
      parentSha: first.headSha,
      round: 1,
      tier: "A",
      sessionIds: ["sess_1"],
      summary: "Typed a again.",
      card: "card two",
    });
    expect(second.headSha).not.toBe(first.headSha);
    const parent = await git(repo, ["rev-parse", second.headSha + "^"]);
    expect(parent).toBe(first.headSha);
    const remoteRef = await git(repo, ["ls-remote", remote, "refs/heads/" + second.branch]);
    expect(remoteRef.startsWith(second.headSha)).toBe(true);
    expect(second.created).toBe(false);
    expect(github.bodies[github.bodies.length - 1]).toEqual({ n: 100, body: "card two" });
    expect(github.prs.length).toBe(1);
  });

  it("fails when the branch on the remote cannot be fast-forwarded", async () => {
    const tree1 = await treeFor("export const a: number = 1;\n");
    const first = await openOrUpdatePr(ctx, {
      item,
      worktree: wt,
      tree: tree1,
      parentSha: baseSha,
      round: 0,
      tier: "A",
      sessionIds: ["sess_1"],
      summary: "Typed a.",
      card: "card one",
    });
    await git(repo, ["checkout", "-q", "-b", "tmp", baseSha]);
    fs.writeFileSync(path.join(repo, "lib/a.ts"), "export const a = 3;\n");
    await git(repo, ["commit", "-q", "-am", "other"], { env: ident });
    await git(repo, ["push", "-q", "--force", "origin", "tmp:refs/heads/" + first.branch]);
    const tree2 = await treeFor("export const a: number = 2;\n");
    await expect(openOrUpdatePr(ctx, {
      item,
      worktree: wt,
      tree: tree2,
      parentSha: first.headSha,
      round: 1,
      tier: "A",
      sessionIds: ["sess_1"],
      summary: "Typed a again.",
      card: "card two",
    })).rejects.toThrow(/push of.*failed/);
  });
});
