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

const CommentSchema = z.object({
  id: z.number(),
  body: z.string().nullable().optional(),
});

const CheckRunSchema = z.object({
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  head_sha: z.string(),
  html_url: z.string().nullable().optional(),
});

export type CheckRun = z.infer<typeof CheckRunSchema>;

const CheckRunsPageSchema = z.object({
  total_count: z.number(),
  check_runs: z.array(CheckRunSchema),
});

const MergeSchema = z.object({
  sha: z.string(),
  merged: z.boolean(),
});

const MessageSchema = z.object({
  message: z.string(),
});

export type MergeOutcome =
  | { ok: true; sha: string }
  | { ok: false; reason: "not-mergeable" | "head-moved"; message: string };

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

    async upsertComment(
      n: number,
      marker: string,
      body: string
    ): Promise<{ id: number; created: boolean }> {
      const text = body.includes(marker) ? body : marker + "\n" + body;
      let targetId: number | undefined;

      for (let page = 1; page <= 20; page++) {
        const res = await request(
          "GET",
          repoPath + "/issues/" + n + "/comments?per_page=100&page=" + page
        );
        const list = parse(z.array(CommentSchema), res.data, "comment list");
        const found = list.find((c) => (c.body ?? "").includes(marker));
        if (found !== undefined) {
          targetId = found.id;
          break;
        }
        if (list.length < 100) {
          break;
        }
      }

      if (targetId !== undefined) {
        await request("PATCH", repoPath + "/issues/comments/" + targetId, {
          body: text,
        });
        return { id: targetId, created: false };
      }

      const res = await request("POST", repoPath + "/issues/" + n + "/comments", {
        body: text,
      });
      const createdComment = parse(CommentSchema, res.data, "comment");
      return { id: createdComment.id, created: true };
    },

    async listCheckRuns(sha: string): Promise<CheckRun[]> {
      const runs: CheckRun[] = [];

      for (let page = 1; page <= 20; page++) {
        const res = await request(
          "GET",
          repoPath + "/commits/" + sha + "/check-runs?per_page=100&page=" + page
        );
        const pageData = parse(CheckRunsPageSchema, res.data, "check run list");
        runs.push(...pageData.check_runs);
        if (runs.length >= pageData.total_count || pageData.check_runs.length < 100) {
          break;
        }
      }

      return runs;
    },

    async mergePr(
      n: number,
      input: { sha: string; method: "squash"; title?: string }
    ): Promise<MergeOutcome> {
      const payload: Record<string, unknown> = {
        sha: input.sha,
        merge_method: input.method,
      };
      if (input.title !== undefined) {
        payload["commit_title"] = input.title;
      }

      const res = await request(
        "PUT",
        repoPath + "/pulls/" + n + "/merge",
        payload,
        [405, 409]
      );

      if (res.status === 405 || res.status === 409) {
        const parsedMessage = MessageSchema.safeParse(res.data);
        const msg = parsedMessage.success ? parsedMessage.data.message : "HTTP " + res.status;
        return {
          ok: false,
          reason: res.status === 405 ? "not-mergeable" : "head-moved",
          message: msg,
        };
      }

      const mergeObj = parse(MergeSchema, res.data, "merge result");
      return { ok: true, sha: mergeObj.sha };
    },

    async findOrCreateIssue(
      titleMarker: string,
      title: string,
      body: string
    ): Promise<{ issue: Issue; created: boolean }> {
      let foundIssue: Issue | undefined;

      for (let page = 1; page <= 20; page++) {
        const res = await request(
          "GET",
          repoPath + "/issues?state=open&per_page=100&page=" + page
        );
        const list = parse(z.array(IssueSchema), res.data, "issue list");
        const match = list.find(
          (i) => i.pull_request === undefined && i.title.includes(titleMarker)
        );
        if (match !== undefined) {
          foundIssue = match;
          break;
        }
        if (list.length < 100) {
          break;
        }
      }

      if (foundIssue !== undefined) {
        return { issue: foundIssue, created: false };
      }

      const res = await request("POST", repoPath + "/issues", {
        title,
        body,
      });
      const createdIssue = parse(IssueSchema, res.data, "issue");
      return { issue: createdIssue, created: true };
    },
  };
}

export type GitHubClient = ReturnType<typeof createGitHubClient>;
