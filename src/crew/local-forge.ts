import fs from "node:fs";
import { z } from "zod";
import type { CheckRun, Issue, MergeOutcome, PullRequest } from "../github/client.js";
import type { GateSetup } from "./gate-deps.js";
import { writeJsonAtomic } from "./state.js";

const LocalPrSchema = z.object({
  number: z.number(),
  state: z.string(),
  title: z.string(),
  html_url: z.string(),
  head: z.object({ ref: z.string(), sha: z.string() }),
  base: z.object({ ref: z.string() }),
  body: z.string(),
  labels: z.array(z.string()),
});

const LocalIssueSchema = z.object({
  number: z.number(),
  title: z.string(),
  html_url: z.string(),
  state: z.string(),
  body: z.string(),
});

const LocalCommentSchema = z.object({
  n: z.number(),
  marker: z.string(),
  body: z.string(),
});

const ForgeSchema = z.object({
  prs: z.array(LocalPrSchema),
  issues: z.array(LocalIssueSchema),
  comments: z.array(LocalCommentSchema),
});

type LocalPr = z.infer<typeof LocalPrSchema>;
type LocalIssue = z.infer<typeof LocalIssueSchema>;

export type LocalForgeState = z.infer<typeof ForgeSchema>;

export function readForge(file: string): LocalForgeState {
  if (!fs.existsSync(file)) {
    return { prs: [], issues: [], comments: [] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err: unknown) {
    throw new Error("local forge file " + file + " is not valid", { cause: err });
  }
  const parsed = ForgeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("local forge file " + file + " is not valid", { cause: parsed.error });
  }
  return parsed.data;
}

function prOf(pr: LocalPr): PullRequest {
  return {
    number: pr.number,
    state: pr.state,
    title: pr.title,
    html_url: pr.html_url,
    head: { ref: pr.head.ref, sha: pr.head.sha },
    base: { ref: pr.base.ref },
  };
}

function issueOf(issue: LocalIssue): Issue {
  return {
    number: issue.number,
    title: issue.title,
    html_url: issue.html_url,
    state: issue.state,
    body: issue.body,
  };
}

function nextNumber(state: LocalForgeState): number {
  return state.prs.length + state.issues.length + 1;
}

export function localForge(file: string): GateSetup["github"] {
  function getState(): LocalForgeState {
    return readForge(file);
  }

  function saveState(state: LocalForgeState): void {
    writeJsonAtomic(file, state);
  }

  return {
    async findPrByHead(branch: string): Promise<PullRequest | undefined> {
      const state = getState();
      const found = state.prs.find((p) => p.head.ref === branch);
      return found ? prOf(found) : undefined;
    },

    async createPr(input: {
      title: string;
      head: string;
      base: string;
      body: string;
      draft?: boolean;
    }): Promise<PullRequest> {
      const state = getState();
      const number = nextNumber(state);
      const pr: LocalPr = {
        number,
        state: "open",
        title: input.title,
        html_url: "local:pull/" + number,
        head: { ref: input.head, sha: "" },
        base: { ref: input.base },
        body: input.body,
        labels: [],
      };
      state.prs.push(pr);
      saveState(state);
      return prOf(pr);
    },

    async getPr(n: number): Promise<PullRequest> {
      const state = getState();
      const pr = state.prs.find((p) => p.number === n);
      if (!pr) {
        throw new Error("no local pull request " + n);
      }
      return prOf(pr);
    },

    async updateIssue(
      n: number,
      input: { title?: string; body?: string; state?: "open" | "closed" }
    ): Promise<Issue> {
      const state = getState();
      const target = state.prs.find((p) => p.number === n) ?? state.issues.find((i) => i.number === n);
      if (!target) {
        throw new Error("no local pull request or issue " + n);
      }
      if (input.title !== undefined) {
        target.title = input.title;
      }
      if (input.body !== undefined) {
        target.body = input.body;
      }
      if (input.state !== undefined) {
        target.state = input.state;
      }
      saveState(state);
      return {
        number: target.number,
        title: target.title,
        html_url: target.html_url,
        state: target.state,
        body: target.body,
      };
    },

    async addLabels(n: number, labels: string[]): Promise<void> {
      const state = getState();
      const pr = state.prs.find((p) => p.number === n);
      if (!pr) {
        throw new Error("no local pull request " + n);
      }
      for (const label of labels) {
        if (!pr.labels.includes(label)) {
          pr.labels.push(label);
        }
      }
      saveState(state);
    },

    async listCheckRuns(): Promise<CheckRun[]> {
      return [];
    },

    async mergePr(): Promise<MergeOutcome> {
      return { ok: false, reason: "not-mergeable", message: "local mode never merges" };
    },

    async upsertComment(
      n: number,
      marker: string,
      body: string
    ): Promise<{ id: number; created: boolean }> {
      const state = getState();
      const index = state.comments.findIndex((c) => c.n === n && c.marker === marker);
      let created = false;
      let commentIndex: number;
      if (index !== -1) {
        state.comments[index].body = body;
        commentIndex = index;
      } else {
        state.comments.push({ n, marker, body });
        commentIndex = state.comments.length - 1;
        created = true;
      }
      saveState(state);
      return { id: commentIndex + 1, created };
    },

    async findOrCreateIssue(
      titleMarker: string,
      title: string,
      body: string
    ): Promise<{ issue: Issue; created: boolean }> {
      const state = getState();
      const existing = state.issues.find(
        (i) => i.state === "open" && i.title.includes(titleMarker)
      );
      if (existing) {
        return { issue: issueOf(existing), created: false };
      }
      const number = nextNumber(state);
      const issue: LocalIssue = {
        number,
        title,
        html_url: "local:issues/" + number,
        state: "open",
        body,
      };
      state.issues.push(issue);
      saveState(state);
      return { issue: issueOf(issue), created: true };
    },
  };
}
