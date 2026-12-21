import { setTimeout } from "node:timers/promises";

export type RetryOptions = {
  attempts: number;
  baseMs: number;
  maxMs: number;
  isRetryable?: (error: unknown) => boolean;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

export async function retry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions
): Promise<T> {
  const {
    attempts,
    baseMs,
    maxMs,
    isRetryable = () => true,
    sleep = setTimeout,
    random = Math.random,
  } = options;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      if (attempt >= attempts || !isRetryable(error)) {
        throw error;
      }

      let delayMs: number;
      const retryAfterMs =
        typeof error === "object" && error !== null && "retryAfterMs" in error && typeof error.retryAfterMs === "number"
          ? error.retryAfterMs
          : undefined;
      if (typeof retryAfterMs === "number" && retryAfterMs >= 0) {
        delayMs = Math.min(retryAfterMs, maxMs);
      } else {
        const delay = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
        delayMs = Math.round(delay / 2 + random() * (delay / 2));
      }
      await sleep(delayMs);
    }
  }
  throw new Error("Unreachable");
}
