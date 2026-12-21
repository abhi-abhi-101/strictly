import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { createJsonRequester, parseJson, HttpError } from "../../src/util/http.js";
import type { FetchLike } from "../../src/util/http.js";

const TOKEN = ["ghp", "_", "a".repeat(36)].join("");

function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function make(
  responses: (Response | Error)[],
  sleep: (ms: number) => Promise<void> = async () => {}
): { request: ReturnType<typeof createJsonRequester>; calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch: FetchLike = async (url, init) => {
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

  const request = createJsonRequester({
    service: "GitHub",
    baseUrl: "https://api.example.test",
    headers: { Authorization: "Bearer " + TOKEN },
    secrets: [TOKEN],
    fetch,
    sleep,
    now: () => 1_000_000,
  });

  return { request, calls };
}

describe("json requester", () => {
  it("1. request GET returns data and correct headers", async () => {
    const { request, calls } = make([json(200, { a: 1 })]);
    const res = await request("GET", "/x");
    expect(res).toEqual({ status: 200, data: { a: 1 } });
    expect(calls[0].url).toBe("https://api.example.test/x");
    expect(new Headers(calls[0].init.headers).get("authorization")).toBe("Bearer " + TOKEN);
  });

  it("2. request POST with body sets content-type and json body", async () => {
    const { request, calls } = make([json(201, {})]);
    await request("POST", "/x", { b: 2 });
    expect(calls[0].init.method).toBe("POST");
    expect(new Headers(calls[0].init.headers).get("content-type")).toBe("application/json");
    expect(calls[0].init.body).toBe('{"b":2}');
  });

  it("3. 204 response returns data as null", async () => {
    const { request } = make([new Response(null, { status: 204 })]);
    const res = await request("GET", "/x");
    expect(res).toEqual({ status: 204, data: null });
  });

  it("4. retries on 502 and succeeds on 200", async () => {
    const { request, calls } = make([json(502, { message: "bad gateway" }), json(200, {})]);
    const res = await request("GET", "/x");
    expect(res.status).toBe(200);
    expect(calls.length).toBe(2);
  });

  it("5. retries on 429 with retry-after header and calls sleep with correct ms", async () => {
    const sleepSpy = vi.fn(async () => {});
    const { request, calls } = make(
      [json(429, { message: "slow down" }, { "retry-after": "2" }), json(200, {})],
      sleepSpy
    );
    const res = await request("GET", "/x");
    expect(res.status).toBe(200);
    expect(sleepSpy).toHaveBeenCalledWith(2000);
    expect(calls.length).toBe(2);
  });

  it("6. retries on 403 with x-ratelimit-remaining 0 and x-ratelimit-reset", async () => {
    const sleepSpy = vi.fn(async () => {});
    const { request, calls } = make(
      [
        json(
          403,
          { message: "rate limit" },
          { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1005" }
        ),
        json(200, {}),
      ],
      sleepSpy
    );
    const res = await request("GET", "/x");
    expect(res.status).toBe(200);
    expect(sleepSpy).toHaveBeenCalledWith(6000);
    expect(calls.length).toBe(2);
  });

  it("7. 403 forbidden without rate limit exhaustion rejects as non-retryable", async () => {
    const { request, calls } = make([json(403, { message: "forbidden" })]);
    const err = await request("GET", "/x").catch((e: unknown) => e);
    if (!(err instanceof HttpError)) throw new Error("expected an HttpError");
    expect(err.status).toBe(403);
    expect(err.retryable).toBe(false);
    expect(calls.length).toBe(1);
  });

  it("8. 404 error message redacts secret token", async () => {
    const { request } = make([json(404, { message: "Not Found " + TOKEN })]);
    const err = await request("GET", "/x").catch((e: unknown) => e);
    if (!(err instanceof HttpError)) throw new Error("expected an HttpError");
    expect(err.message).toContain("GitHub GET /x failed with 404");
    expect(err.message).toContain("Not Found");
    expect(err.message).not.toContain(TOKEN);
  });

  it("9. network errors exhaust attempts and reject with status 0 and redacted message", async () => {
    const { request, calls } = make([
      new Error("connect failed for " + TOKEN),
      new Error("connect failed for " + TOKEN),
      new Error("connect failed for " + TOKEN),
      new Error("connect failed for " + TOKEN),
    ]);
    const err = await request("GET", "/x").catch((e: unknown) => e);
    if (!(err instanceof HttpError)) throw new Error("expected an HttpError");
    expect(err.status).toBe(0);
    expect(calls.length).toBe(4);
    expect(err.message).not.toContain(TOKEN);
  });

  it("10. allowStatuses considers specified status successful", async () => {
    const { request } = make([json(409, { message: "moved" })]);
    const res = await request("PUT", "/m", {}, [409]);
    expect(res).toEqual({ status: 409, data: { message: "moved" } });
  });

  it("11. plain text failure message ends with plain text", async () => {
    const { request } = make([new Response("plain text failure", { status: 400 })]);
    const err = await request("GET", "/x").catch((e: unknown) => e);
    if (!(err instanceof HttpError)) throw new Error("expected an HttpError");
    expect(err.message.endsWith("plain text failure")).toBe(true);
  });

  it("12. parseJson validates or throws HttpError", () => {
    const schema = z.object({ n: z.number() });
    const val = parseJson(schema, { n: 1 }, "thing", "GitHub");
    expect(val).toEqual({ n: 1 });

    expect(() => parseJson(schema, { n: "x" }, "thing", "GitHub")).toThrow(HttpError);
    let thrown: unknown;
    try {
      parseJson(schema, { n: "x" }, "thing", "GitHub");
    } catch (e) {
      thrown = e;
    }
    if (!(thrown instanceof HttpError)) throw new Error("expected HttpError");
    expect(thrown.message).toBe("GitHub returned an unexpected thing");
  });
});
