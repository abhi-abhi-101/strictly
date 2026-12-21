import { z } from "zod";
import { retry } from "./retry.js";
import { Redactor } from "./redact.js";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export class HttpError extends Error {
  readonly name = "HttpError";

  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
    readonly retryAfterMs?: number
  ) {
    super(message);
  }
}

export type JsonRequesterOptions = {
  service: string;
  baseUrl: string;
  headers: Record<string, string>;
  secrets: string[];
  fetch?: FetchLike;
  timeoutMs?: number;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export type JsonResponse = {
  status: number;
  data: unknown;
};

export type JsonRequest = (
  method: string,
  path: string,
  body?: unknown,
  allowStatuses?: number[]
) => Promise<JsonResponse>;

export function createJsonRequester(options: JsonRequesterOptions): JsonRequest {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 30000;
  const attempts = options.attempts ?? 4;
  const now = options.now ?? Date.now;
  const redactor = new Redactor(options.secrets);

  return async (
    method: string,
    path: string,
    body?: unknown,
    allowStatuses: number[] = []
  ): Promise<JsonResponse> => {
    const url = options.baseUrl + path;
    const headers: Record<string, string> = { ...options.headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    const fn = async (): Promise<JsonResponse> => {
      let res: Response;
      try {
        res = await fetchFn(url, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error: unknown) {
        const errMessage = error instanceof Error ? error.message : String(error);
        const msg = redactor.redact(
          options.service + " " + method + " " + path + ": " + errMessage
        );
        throw new HttpError(msg, 0, true);
      }

      const status = res.status;
      const isSuccess = (status >= 200 && status < 300) || allowStatuses.includes(status);

      if (isSuccess) {
        if (status === 204) {
          return { status, data: null };
        }
        const contentType = res.headers.get("content-type") || "";
        if (contentType.includes("json")) {
          let data: unknown;
          try {
            data = await res.json();
          } catch {
            data = null;
          }
          return { status, data };
        }
        return { status, data: null };
      }

      let responseText: string;
      try {
        responseText = await res.text();
      } catch {
        responseText = "";
      }

      let parsedMessage: string | undefined;
      try {
        const jsonBody: unknown = JSON.parse(responseText);
        if (
          typeof jsonBody === "object" &&
          jsonBody !== null &&
          "message" in jsonBody &&
          typeof jsonBody.message === "string"
        ) {
          parsedMessage = jsonBody.message;
        }
      } catch {
        // not json
      }

      const text = parsedMessage ?? responseText.slice(0, 200);
      const message = redactor.redact(
        options.service + " " + method + " " + path + " failed with " + status + ": " + text
      );

      const retryAfterHeader = res.headers.get("retry-after");
      let retryAfterMs: number | undefined;
      if (retryAfterHeader !== null) {
        const seconds = Number(retryAfterHeader);
        if (!Number.isNaN(seconds)) {
          retryAfterMs = seconds * 1000;
        }
      } else {
        const rateLimitReset = res.headers.get("x-ratelimit-reset");
        if (rateLimitReset !== null) {
          const reset = Number(rateLimitReset);
          if (!Number.isNaN(reset)) {
            retryAfterMs = Math.max(0, reset * 1000 - now()) + 1000;
          }
        }
      }

      const rateLimitRemaining = res.headers.get("x-ratelimit-remaining");
      const isRateLimitZero = rateLimitRemaining === "0";

      if (status === 429 || status >= 500 || (status === 403 && isRateLimitZero)) {
        throw new HttpError(message, status, true, retryAfterMs);
      }

      throw new HttpError(message, status, false);
    };

    const retryOptions: Parameters<typeof retry>[1] = {
      attempts,
      baseMs: 1000,
      maxMs: 60000,
      isRetryable: (e) => e instanceof HttpError && e.retryable,
    };
    if (options.sleep) {
      retryOptions.sleep = options.sleep;
    }

    return await retry(fn, retryOptions);
  };
}

export function parseJson<T>(
  schema: z.ZodType<T>,
  data: unknown,
  what: string,
  service: string
): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HttpError(service + " returned an unexpected " + what, 0, false);
  }
  return result.data;
}
