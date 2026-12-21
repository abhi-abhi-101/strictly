import { describe, it, expect } from "vitest";
import { createSonarClient } from "../../src/sonar/client.js";
import { HttpError } from "../../src/util/http.js";
import type { FetchLike } from "../../src/util/http.js";

const TOKEN = ["sqa", "_", "c".repeat(40)].join("");

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function make(
  responses: (Response | Error)[]
): { client: ReturnType<typeof createSonarClient>; calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch: FetchLike = async (url: string, init: RequestInit) => {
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

  const client = createSonarClient({
    host: "https://sonar.example.test/",
    token: TOKEN,
    organization: "org1",
    fetch,
    sleep: async () => {},
  });

  return { client, calls };
}

describe("SonarQube client", () => {
  it("reads the gate status and conditions of a pull request with the right query", async () => {
    const { client, calls } = make([
      json(200, {
        projectStatus: {
          status: "ERROR",
          conditions: [
            {
              status: "ERROR",
              metricKey: "new_coverage",
              comparator: "LT",
              errorThreshold: "80",
              actualValue: "61.0",
            },
          ],
        },
      }),
    ]);
    const res = await client.projectStatus({ projectKey: "p", pullRequest: "5" });
    expect(res).toEqual({
      status: "ERROR",
      conditions: [
        {
          status: "ERROR",
          metricKey: "new_coverage",
          comparator: "LT",
          errorThreshold: "80",
          actualValue: "61.0",
        },
      ],
    });
    const parsedUrl = new URL(calls[0].url);
    expect(parsedUrl.origin + parsedUrl.pathname).toBe(
      "https://sonar.example.test/api/qualitygates/project_status"
    );
    expect(parsedUrl.searchParams.get("projectKey")).toBe("p");
    expect(parsedUrl.searchParams.get("pullRequest")).toBe("5");
    expect(parsedUrl.searchParams.get("organization")).toBe("org1");
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get("authorization")).toBe("Bearer " + TOKEN);
  });

  it("returns status OK with empty conditions when missing", async () => {
    const { client } = make([
      json(200, {
        projectStatus: {
          status: "OK",
        },
      }),
    ]);
    const res = await client.projectStatus({ projectKey: "p" });
    expect(res).toEqual({ status: "OK", conditions: [] });
  });

  it("returns UNKNOWN for unrecognized status", async () => {
    const { client } = make([
      json(200, {
        projectStatus: {
          status: "WARN",
        },
      }),
    ]);
    const res = await client.projectStatus({ projectKey: "p" });
    expect(res.status).toBe("UNKNOWN");
  });

  it("returns UNKNOWN when projectStatus shape is invalid", async () => {
    const { client } = make([
      json(200, {
        nothing: true,
      }),
    ]);
    const res = await client.projectStatus({ projectKey: "p" });
    expect(res.status).toBe("UNKNOWN");
  });

  it("returns UNKNOWN on 401 error without throwing", async () => {
    const { client } = make([json(401, { errors: [{ msg: "unauthorized" }] })]);
    const res = await client.projectStatus({ projectKey: "p" });
    expect(res.status).toBe("UNKNOWN");
  });

  it("returns UNKNOWN after network failures across attempts", async () => {
    const { client } = make([
      new Error("network down"),
      new Error("network down"),
      new Error("network down"),
      new Error("network down"),
    ]);
    const res = await client.projectStatus({ projectKey: "p" });
    expect(res.status).toBe("UNKNOWN");
  });

  it("searches issues across multiple pages with correct parameters", async () => {
    const page1Issues = Array.from({ length: 500 }, (_, i) => ({
      key: "k" + i,
      rule: "typescript:S4325",
      component: "p:lib/a.ts",
      line: 3,
      message: "m",
    }));
    const page2Issues = [
      {
        key: "k500",
        rule: "typescript:S4325",
        component: "p:lib/a.ts",
        line: 3,
        message: "m",
      },
    ];
    const { client, calls } = make([
      json(200, {
        paging: { pageIndex: 1, pageSize: 500, total: 501 },
        issues: page1Issues,
      }),
      json(200, {
        paging: { pageIndex: 2, pageSize: 500, total: 501 },
        issues: page2Issues,
      }),
    ]);
    const res = await client.searchIssues({
      componentKeys: "p",
      types: ["CODE_SMELL", "BUG"],
    });
    expect(res.length).toBe(501);
    const url1 = new URL(calls[0].url);
    expect(url1.searchParams.get("types")).toBe("CODE_SMELL,BUG");
    expect(url1.searchParams.get("ps")).toBe("500");
    expect(url1.searchParams.get("p")).toBe("1");

    const url2 = new URL(calls[1].url);
    expect(url2.searchParams.get("p")).toBe("2");
  });

  it("lists project pull requests", async () => {
    const { client } = make([
      json(200, {
        pullRequests: [
          {
            key: "5",
            title: "t",
            branch: "b",
            status: { qualityGateStatus: "OK" },
          },
        ],
      }),
    ]);
    const res = await client.pullRequests("p");
    expect(res).toEqual([
      {
        key: "5",
        title: "t",
        branch: "b",
        status: { qualityGateStatus: "OK" },
      },
    ]);
  });

  it("fetches rule details and sends key parameter", async () => {
    const { client, calls } = make([
      json(200, {
        rule: {
          key: "typescript:S4325",
          name: "Redundant casts",
          mdDesc: "d",
        },
      }),
    ]);
    const res = await client.rule("typescript:S4325");
    expect(res.name).toBe("Redundant casts");
    const parsedUrl = new URL(calls[0].url);
    expect(parsedUrl.searchParams.get("key")).toBe("typescript:S4325");
  });

  it("fetches fixed issues with correct statuses and resolutions", async () => {
    const { client, calls } = make([
      json(200, {
        paging: { pageIndex: 1, pageSize: 500, total: 0 },
        issues: [],
      }),
    ]);
    const res = await client.fixedIssues("p");
    expect(res).toEqual([]);
    const parsedUrl = new URL(calls[0].url);
    expect(parsedUrl.searchParams.get("statuses")).toBe("CLOSED");
    expect(parsedUrl.searchParams.get("resolutions")).toBe("FIXED");
  });

  it("rejects with HttpError on 404 without exposing token", async () => {
    const { client } = make([json(404, { errors: [{ msg: "not found " + TOKEN }] })]);
    const err = await client.rule("x").catch((e: unknown) => e);
    if (!(err instanceof HttpError)) {
      throw new Error("expected HttpError");
    }
    expect(err.status).toBe(404);
    expect(err.message).not.toContain(TOKEN);
  });
});
