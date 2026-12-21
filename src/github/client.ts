import { z } from "zod";
import { createJsonRequester, parseJson } from "../util/http.js";
import type { FetchLike } from "../util/http.js";

export type GitHubClientOptions = {
  token: string;
  repo: string;
  fetch?: FetchLike;
  baseUrl?: string;
  timeoutMs?: number;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const PullRequestSchema = z.object({
  number: z.number(),
  state: z.string(),
  title: z.string(),
  html_url: z.string(),
  merged_at: z.string().nullable().optional(),
  merged: z.boolean().optional(),
  mergeable: z.boolean().nullable().optional(),
  head: z.object({
    ref: z.string(),
    sha: z.string(),
  }),
  base: z.object({
    ref: z.string(),
  }),
});

export type PullRequest = z.infer<typeof PullRequestSchema>;

const IssueSchema = z.object({
  number: z.number(),
  title: z.string(),
  html_url: z.string(),
  state: z.string(),
  body: z.string().nullable().optional(),
  pull_request: z.unknown().optional(),
});

export type Issue = z.infer<typeof IssueSchema>;

const CommitSchema = z.object({
  sha: z.string(),
  commit: z.object({
    message: z.string(),
    tree: z.object({
      sha: z.string(),
    }),
  }),
  parents: z.array(z.object({ sha: z.string() })),
});

export type CommitInfo = {
  sha: string;
  message: string;
  tree: string;
  parents: string[];
};

export function createGitHubClient(options: GitHubClientOptions) {
  const baseUrl = options.baseUrl ?? "https://api.github.com";
  const request = createJsonRequester({
    service: "GitHub",
    baseUrl,
    headers: {
      Authorization: "Bearer " + options.token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "strictly-crew",
    },
    secrets: [options.token],
    fetch: options.fetch,
    timeoutMs: options.timeoutMs,
    attempts: options.attempts,
    sleep: options.sleep,
    now: options.now,
  });

  const repoPath = "/repos/" + options.repo;
  const owner = options.repo.split("/")[0] ?? "";
  const parse = <T>(schema: z.ZodType<T>, data: unknown, what: string): T =>
    parseJson(schema, data, what, "GitHub");

  return {
    async findPrByHead(branch: string): Promise<PullRequest | undefined> {
      const res = await request(
        "GET",
        repoPath + "/pulls?state=all&head=" + encodeURIComponent(owner + ":" + branch)
      );
      const list = parse(z.array(PullRequestSchema), res.data, "pull request list");
      return list[0];
    },

    async createPr(input: {
      title: string;
      head: string;
      base: string;
      body: string;
      draft?: boolean;
    }): Promise<PullRequest> {
      const res = await request("POST", repoPath + "/pulls", input);
      return parse(PullRequestSchema, res.data, "pull request");
    },

    async getPr(n: number): Promise<PullRequest> {
      const res = await request("GET", repoPath + "/pulls/" + n);
      return parse(PullRequestSchema, res.data, "pull request");
    },

    async addLabels(n: number, labels: string[]): Promise<void> {
      await request("POST", repoPath + "/issues/" + n + "/labels", { labels });
    },

    async updateIssue(
      n: number,
      input: { title?: string; body?: string; state?: "open" | "closed" }
    ): Promise<Issue> {
      const res = await request("PATCH", repoPath + "/issues/" + n, input);
      return parse(IssueSchema, res.data, "issue");
    },

    async getCommit(sha: string): Promise<CommitInfo> {
      const res = await request("GET", repoPath + "/commits/" + sha);
      const commitObj = parse(CommitSchema, res.data, "commit");
      return {
        sha: commitObj.sha,
        message: commitObj.commit.message,
        tree: commitObj.commit.tree.sha,
        parents: commitObj.parents.map((p) => p.sha),
      };
    },
  };
}

export type GitHubClient = ReturnType<typeof createGitHubClient>;
