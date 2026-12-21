import { describe, it, expect } from "vitest";
import { createGitHubClient } from "../../src/github/client.js";
import { HttpError } from "../../src/util/http.js";

const TOKEN = ["ghp", "_", "b".repeat(36)].join("");

const pr = {
  number: 5,
  state: "open",
  title: "t",
  html_url: "https://github.com/octo/swagger/pull/5",
  merged_at: null,
  head: { ref: "strictly/n1/ratchet/a", sha: "a".repeat(40) },
  base: { ref: "main" },
};

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function make(
  responses: (Response | Error)[]
): { client: ReturnType<typeof createGitHubClient>; calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) {
      throw new Error("no more responses");
    }
    if (next instanceof Error) {
      throw next;
    }
    return next;
  };

  const client = createGitHubClient({
    token: TOKEN,
    repo: "octo/swagger",
    fetch,
    sleep: async () => {},
  });

  return { client, calls };
}

describe("GitHub client", () => {
  it("finds a pull request by head branch", async () => {
    const { client, calls } = make([json(200, [pr])]);
    const res = await client.findPrByHead("strictly/n1/ratchet/a");
    expect(res).toEqual(expect.objectContaining({ number: 5 }));
    expect(calls[0].url).toBe(
      "https://api.github.com/repos/octo/swagger/pulls?state=all&head=" +
        encodeURIComponent("octo:strictly/n1/ratchet/a")
    );
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get("authorization")).toBe("Bearer " + TOKEN);
    expect(headers.get("accept")).toBe("application/vnd.github+json");
    expect(headers.get("x-github-api-version")).toBe("2022-11-28");
  });

  it("returns undefined when no pull request matches", async () => {
    const { client } = make([json(200, [])]);
    const res = await client.findPrByHead("strictly/n1/ratchet/a");
    expect(res).toBeUndefined();
  });

  it("creates a pull request", async () => {
    const { client, calls } = make([json(201, pr)]);
    const res = await client.createPr({
      title: "t",
      head: "h",
      base: "main",
      body: "b",
    });
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].url.endsWith("/repos/octo/swagger/pulls")).toBe(true);
    const bodyObj: unknown = JSON.parse(String(calls[0].init.body));
    expect(bodyObj).toMatchObject({ head: "h", base: "main" });
    expect(res.number).toBe(5);
  });

  it("rejects invalid pull request JSON", async () => {
    const { client } = make([json(200, { number: "x" })]);
    const err = await client.getPr(5).catch((e: unknown) => e);
    if (!(err instanceof HttpError)) throw new Error("expected HttpError");
    expect(err.message).toBe("GitHub returned an unexpected pull request");
  });

  it("adds labels to an issue", async () => {
    const { client, calls } = make([json(200, [])]);
    await client.addLabels(7, ["strictly"]);
    expect(calls[0].url).toBe("https://api.github.com/repos/octo/swagger/issues/7/labels");
    expect(calls[0].init.body).toBe('{"labels":["strictly"]}');
  });

  it("updates an issue state", async () => {
    const { client, calls } = make([
      json(200, { number: 8, title: "t", html_url: "u", state: "closed" }),
    ]);
    const res = await client.updateIssue(8, { state: "closed" });
    expect(calls[0].init.method).toBe("PATCH");
    expect(res.state).toBe("closed");
  });

  it("gets commit info", async () => {
    const { client } = make([
      json(200, {
        sha: "d".repeat(40),
        commit: {
          message: "m\n\nTirion-Session: sess_1",
          tree: { sha: "e".repeat(40) },
        },
        parents: [{ sha: "f".repeat(40) }],
      }),
    ]);
    const res = await client.getCommit("d".repeat(40));
    expect(res).toEqual({
      sha: "d".repeat(40),
      message: "m\n\nTirion-Session: sess_1",
      tree: "e".repeat(40),
      parents: ["f".repeat(40)],
    });
  });

  it("redacts token from 404 errors", async () => {
    const { client } = make([json(404, { message: "Not Found " + TOKEN })]);
    const err = await client.getPr(5).catch((e: unknown) => e);
    if (!(err instanceof HttpError)) throw new Error("expected HttpError");
    expect(err.status).toBe(404);
    expect(err.message).not.toContain(TOKEN);
  });

  it("updates existing comment when marker is present", async () => {
    const { client, calls } = make([
      json(200, [
        { id: 1, body: "other" },
        { id: 2, body: "<!-- strictly -->\nold" },
      ]),
      json(200, { id: 2, body: "x" }),
    ]);
    const res = await client.upsertComment(5, "<!-- strictly -->", "hello");
    expect(res).toEqual({ id: 2, created: false });
    expect(calls[1].url).toBe("https://api.github.com/repos/octo/swagger/issues/comments/2");
    const bodyObj: unknown = JSON.parse(String(calls[1].init.body));
    expect(bodyObj).toEqual({ body: "<!-- strictly -->\nhello" });
  });

  it("creates new comment when marker is absent", async () => {
    const { client, calls } = make([json(200, []), json(201, { id: 9, body: "x" })]);
    const res = await client.upsertComment(5, "<!-- strictly -->", "hello");
    expect(res).toEqual({ id: 9, created: true });
    expect(calls[1].url.endsWith("/issues/5/comments")).toBe(true);
  });

  it("pages through comments until found or end", async () => {
    const page1Comments = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      body: "c",
    }));
    const { client, calls } = make([
      json(200, page1Comments),
      json(200, [{ id: 101, body: "<!-- strictly --> old" }]),
      json(200, { id: 101 }),
    ]);
    const res = await client.upsertComment(5, "<!-- strictly -->", "hello");
    expect(res).toEqual({ id: 101, created: false });
    expect(calls[1].url).toContain("page=2");
  });

  it("lists check runs for a commit", async () => {
    const run = (name: string) => ({
      name,
      status: "completed",
      conclusion: "success",
      head_sha: "a".repeat(40),
    });
    const { client } = make([
      json(200, {
        total_count: 2,
        check_runs: [run("build-test"), run("SonarQube")],
      }),
    ]);
    const res = await client.listCheckRuns("a".repeat(40));
    expect(res).toEqual([run("build-test"), run("SonarQube")]);
  });

  it("merges a pull request successfully", async () => {
    const { client, calls } = make([
      json(200, { sha: "c".repeat(40), merged: true, message: "ok" }),
    ]);
    const res = await client.mergePr(5, { sha: "b".repeat(40), method: "squash" });
    expect(res).toEqual({ ok: true, sha: "c".repeat(40) });
    const bodyObj: unknown = JSON.parse(String(calls[0].init.body));
    expect(bodyObj).toEqual({ sha: "b".repeat(40), merge_method: "squash" });
  });

  it("returns not-mergeable on 405 error", async () => {
    const { client } = make([json(405, { message: "Pull Request is not mergeable" })]);
    const res = await client.mergePr(5, { sha: "b".repeat(40), method: "squash" });
    expect(res).toEqual({
      ok: false,
      reason: "not-mergeable",
      message: "Pull Request is not mergeable",
    });
  });

  it("returns head-moved on 409 error", async () => {
    const { client } = make([json(409, { message: "Head branch was modified" })]);
    const res = await client.mergePr(5, { sha: "b".repeat(40), method: "squash" });
    expect(res).toEqual({
      ok: false,
      reason: "head-moved",
      message: "Head branch was modified",
    });
  });

  it("finds existing issue by title marker skipping pull requests", async () => {
    const { client } = make([
      json(200, [
        {
          number: 3,
          title: "[strictly night] old",
          html_url: "u",
          state: "open",
          pull_request: {},
        },
        {
          number: 4,
          title: "[strictly night] report",
          html_url: "u",
          state: "open",
        },
      ]),
    ]);
    const res = await client.findOrCreateIssue("[strictly night]", "[strictly night] report", "b");
    expect(res.created).toBe(false);
    expect(res.issue.number).toBe(4);
  });

  it("creates new issue when no matching issue exists", async () => {
    const { client, calls } = make([
      json(200, []),
      json(201, { number: 8, title: "[strictly night] report", html_url: "u", state: "open" }),
    ]);
    const res = await client.findOrCreateIssue("[strictly night]", "[strictly night] report", "b");
    expect(res.created).toBe(true);
    expect(res.issue.number).toBe(8);
    expect(calls[1].url).toBe("https://api.github.com/repos/octo/swagger/issues");
  });
});
