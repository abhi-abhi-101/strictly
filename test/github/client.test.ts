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
  it("1. findPrByHead", async () => {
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

  it("2. findPrByHead returns undefined", async () => {
    const { client } = make([json(200, [])]);
    const res = await client.findPrByHead("strictly/n1/ratchet/a");
    expect(res).toBeUndefined();
  });

  it("3. createPr", async () => {
    const { client, calls } = make([json(201, pr)]);
    const res = await client.createPr({
      title: "t",
      head: "h",
      base: "main",
      body: "b",
    });
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].url.endsWith("/repos/octo/swagger/pulls")).toBe(true);
    const bodyObj = JSON.parse(String(calls[0].init.body)) as { head: string; base: string };
    expect(bodyObj.head).toBe("h");
    expect(bodyObj.base).toBe("main");
    expect(res.number).toBe(5);
  });

  it("4. getPr invalid json rejection", async () => {
    const { client } = make([json(200, { number: "x" })]);
    const err = await client.getPr(5).catch((e: unknown) => e);
    if (!(err instanceof HttpError)) throw new Error("expected HttpError");
    expect(err.message).toBe("GitHub returned an unexpected pull request");
  });

  it("5. addLabels", async () => {
    const { client, calls } = make([json(200, [])]);
    await client.addLabels(7, ["strictly"]);
    expect(calls[0].url).toBe("https://api.github.com/repos/octo/swagger/issues/7/labels");
    expect(calls[0].init.body).toBe('{"labels":["strictly"]}');
  });

  it("6. updateIssue", async () => {
    const { client, calls } = make([
      json(200, { number: 8, title: "t", html_url: "u", state: "closed" }),
    ]);
    const res = await client.updateIssue(8, { state: "closed" });
    expect(calls[0].init.method).toBe("PATCH");
    expect(res.state).toBe("closed");
  });

  it("7. getCommit", async () => {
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

  it("8. getPr 404 does not contain token", async () => {
    const { client } = make([json(404, { message: "Not Found " + TOKEN })]);
    const err = await client.getPr(5).catch((e: unknown) => e);
    if (!(err instanceof HttpError)) throw new Error("expected HttpError");
    expect(err.status).toBe(404);
    expect(err.message).not.toContain(TOKEN);
  });
});
