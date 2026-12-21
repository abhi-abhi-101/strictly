import { describe, it, expect, vi } from "vitest";
import { retry } from "../../src/util/retry.js";

describe("retry", () => {
  it("retries with growing waits until a call succeeds", async () => {
    const sleep = vi.fn();
    const fn = vi.fn().mockRejectedValueOnce(new Error("fail")).mockRejectedValueOnce(new Error("fail")).mockResolvedValueOnce("ok");
    const result = await retry(fn, { attempts: 3, baseMs: 100, maxMs: 10000, sleep, random: () => 0 });
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledWith(50);
    expect(sleep).toHaveBeenCalledWith(100);
  });

  it("gives up at once on an error that is not retryable", async () => {
    const fn = vi.fn().mockRejectedValueOnce(new Error("fail"));
    await expect(retry(fn, { attempts: 3, baseMs: 100, maxMs: 10000, isRetryable: () => false })).rejects.toThrow("fail");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("waits for the retryAfterMs that the error gives", async () => {
    const sleep = vi.fn();
    const fn = vi.fn().mockRejectedValueOnce({ retryAfterMs: 1234 }).mockResolvedValueOnce("ok");
    await retry(fn, { attempts: 2, baseMs: 100, maxMs: 5000, sleep });
    expect(sleep).toHaveBeenCalledWith(1234);
  });
});
