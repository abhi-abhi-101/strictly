import { describe, it, expect } from "vitest";
import { nightHistory } from "../../src/crew/history.js";
import type { PullRequest } from "../../src/github/client.js";
import type { ItemRow } from "../../src/ledger/ledger.js";

function row(night: string, file: string, status: string, prNumber: number | null = null): ItemRow {
  return {
    night,
    id: "ratchet:noImplicitAny:" + file,
    job: "ratchet",
    flag: "noImplicitAny",
    path: file,
    status,
    tier: null,
    attempts: 1,
    prNumber,
  };
}

function pr(number: number, state: string, merge: Partial<Pick<PullRequest, "merged" | "merged_at">> = {}): PullRequest {
  return {
    number,
    state,
    title: "strictly(ratchet): src/x.ts",
    html_url: "https://github.test/pull/" + number,
    head: { ref: "strictly/x", sha: "0".repeat(40) },
    base: { ref: "main" },
    ...merge,
  };
}

function lookup(prs: PullRequest[], asked: number[]): (n: number) => Promise<PullRequest> {
  return async (n) => {
    asked.push(n);
    const found = prs.find((p) => p.number === n);
    if (found === undefined) {
      throw new Error("no pull request " + n);
    }
    return found;
  };
}

describe("night history", () => {
  it("counts the nights an item ended in an issue and keeps the files of open pull requests", async () => {
    const asked: number[] = [];
    const rows = [
      row("2025-01-01", "src/a.ts", "issue"),
      row("2025-01-02", "src/a.ts", "issue"),
      row("2025-01-01", "src/b.ts", "needs_human", 3),
      row("2025-01-02", "src/c.ts", "merged", 4),
      row("2025-01-02", "src/d.ts", "queued"),
    ];
    const history = await nightHistory(rows, lookup([pr(3, "open")], asked));
    expect(history.failedNights).toEqual({ "ratchet:noImplicitAny:src/a.ts": 2 });
    expect([...history.openPrPaths]).toEqual(["src/b.ts"]);
    expect(asked).toEqual([3]);
  });

  it("counts a pull request closed without a merge as a failed night and forgets a merged one", async () => {
    const rows = [
      row("2025-01-01", "src/b.ts", "needs_human", 3),
      row("2025-01-01", "src/c.ts", "needs_human", 5),
      row("2025-01-01", "src/e.ts", "needs_human", 6),
    ];
    const prs = [
      pr(3, "closed", { merged: false }),
      pr(5, "closed", { merged: true }),
      pr(6, "closed", { merged_at: "2025-01-02T03:00:00Z" }),
    ];
    const history = await nightHistory(rows, lookup(prs, []));
    expect(history.failedNights).toEqual({ "ratchet:noImplicitAny:src/b.ts": 1 });
    expect(history.openPrPaths.size).toBe(0);
  });

  it("returns no history for a first night without asking GitHub", async () => {
    const asked: number[] = [];
    const history = await nightHistory([], lookup([], asked));
    expect(history).toEqual({ failedNights: {}, openPrPaths: new Set() });
    expect(asked).toEqual([]);
  });
});
