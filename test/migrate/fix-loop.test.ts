import { describe, it, expect } from "vitest";
import type { WorkItem } from "../../src/types.js";
import type { TirionTurn } from "../../src/migrate/tirion.js";
import type { TirionKind } from "../../src/migrate/tirion-result.js";
import type { FixTurnResult } from "../../src/migrate/migrator.js";
import {
  runFixLoop,
  typesOnly,
  needsRepair,
  type ProofView,
  type FixLoopDeps,
  type FixLoopOptions,
} from "../../src/migrate/fix-loop.js";

const item: WorkItem = {
  id: "ratchet:noImplicitAny:lib/a.ts",
  job: "ratchet",
  flag: "noImplicitAny",
  path: "lib/a.ts",
  strictErrors: { TS7006: 1 },
  diagnostics: ["lib/a.ts:1:10 TS7006 Parameter 'x' implicitly has an 'any' type."],
  shortcuts: [],
  sonarIssues: [],
};

const options: FixLoopOptions = {
  item,
  maxRepairRounds: 2,
  firstTurnRequests: 15,
  repairTurnRequests: 10,
  maxPlainCasts: 3,
};

function turnResult(
  kind: TirionKind,
  changed: string[],
  requests = 4,
  daily = false
): FixTurnResult {
  const turn: TirionTurn = {
    sessionId: "sess_1",
    finalText: "",
    error: undefined,
    requests,
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
    toolCalls: 0,
    denials: 0,
    sandboxDegraded: false,
    approvalBypass: false,
    model: undefined,
    kind,
    daily,
    exitCode: 0,
    timedOut: false,
    durationMs: 0,
  };
  return {
    turn,
    tree: "t".repeat(40),
    changed,
    summary: {
      changed: changed.length > 0,
      summary: "s",
      runtimeChange: undefined,
    },
  };
}

function makeView(tier: "A" | "B" | "C" | "BLOCKED", extra: Partial<ProofView> = {}): ProofView {
  return {
    tier,
    reasons: [],
    findings: [],
    guardReasons: [],
    jsChanged: false,
    jsDiff: "",
    diagnostics: [],
    ...extra,
  };
}

function scriptedDeps(
  turns: FixTurnResult[],
  views: ProofView[]
): { deps: FixLoopDeps; calls: { round: number; brief: string; maxRequests: number; resumeSessionId?: string }[] } {
  const calls: { round: number; brief: string; maxRequests: number; resumeSessionId?: string }[] = [];
  let turnIndex = 0;
  let viewIndex = 0;
  const deps: FixLoopDeps = {
    turn: async (input) => {
      calls.push(input);
      const res = turns[turnIndex];
      if (!res) {
        throw new Error("no turn scripted");
      }
      turnIndex++;
      return res;
    },
    prove: async () => {
      const v = views[viewIndex];
      if (!v) {
        throw new Error("no proof scripted");
      }
      viewIndex++;
      return v;
    },
    diff: async () => {
      return "@@ -1 +1 @@\n+export function f(x: any) {}";
    },
  };
  return { deps, calls };
}

describe("fix loop", () => {
  it("proves tier A on the first turn", async () => {
    const { deps, calls } = scriptedDeps(
      [turnResult("ok", ["lib/a.ts"])],
      [makeView("A")]
    );
    const res = await runFixLoop(deps, options);
    expect(res.status).toBe("proved");
    expect(res.view?.tier).toBe("A");
    expect(res.rounds.length).toBe(1);
    expect(res.rounds[0].purpose).toBe("first");
    expect(res.requests).toBe(4);
    expect(calls[0].round).toBe(0);
    expect(calls[0].maxRequests).toBe(15);
    expect(calls[0].resumeSessionId).toBeUndefined();
    expect(calls[0].brief).toContain("File: lib/a.ts");
  });

  it("repairs a blocked change and resumes the same session", async () => {
    const { deps, calls } = scriptedDeps(
      [turnResult("ok", ["lib/a.ts"]), turnResult("ok", ["lib/a.ts"])],
      [
        makeView("BLOCKED", {
          findings: ["new any: 0 -> 1"],
          guardReasons: ["new any: 0 -> 1"],
        }),
        makeView("A"),
      ]
    );
    const res = await runFixLoop(deps, options);
    expect(res.status).toBe("proved");
    expect(res.view?.tier).toBe("A");
    expect(res.rounds.length).toBe(2);
    expect(res.requests).toBe(8);
    expect(calls[1].round).toBe(1);
    expect(calls[1].maxRequests).toBe(10);
    expect(calls[1].resumeSessionId).toBe("sess_1");
    expect(calls[1].brief).toContain("Result: blocked.");
    expect(calls[1].brief).toContain("Lines you added that use any");
    expect(calls[1].brief).toContain("  1: export function f(x: any) {}");
  });

  it("stops repairing after the configured number of rounds", async () => {
    const { deps } = scriptedDeps(
      [
        turnResult("ok", ["lib/a.ts"]),
        turnResult("ok", ["lib/a.ts"]),
        turnResult("ok", ["lib/a.ts"]),
      ],
      [
        makeView("BLOCKED", { guardReasons: ["blocked"] }),
        makeView("BLOCKED", { guardReasons: ["blocked"] }),
        makeView("BLOCKED", { guardReasons: ["blocked"] }),
      ]
    );
    const res = await runFixLoop(deps, { ...options, maxRepairRounds: 2 });
    expect(res.status).toBe("proved");
    expect(res.view?.tier).toBe("BLOCKED");
    expect(res.rounds.length).toBe(3);
  });

  it("does not repair a tier B that only changed declarations", async () => {
    const { deps } = scriptedDeps(
      [turnResult("ok", ["lib/a.ts"])],
      [makeView("B", { reasons: ["declaration output changed"] })]
    );
    const res = await runFixLoop(deps, options);
    expect(res.status).toBe("proved");
    expect(res.rounds.length).toBe(1);
  });

  it("repairs a types-only fix that changed the JavaScript", async () => {
    const { deps, calls } = scriptedDeps(
      [turnResult("ok", ["lib/a.ts"]), turnResult("ok", ["lib/a.ts"])],
      [
        makeView("B", { jsChanged: true, jsDiff: "-a\n+b" }),
        makeView("A"),
      ]
    );
    const res = await runFixLoop(deps, options);
    expect(res.status).toBe("proved");
    expect(res.rounds.length).toBe(2);
    expect(calls[1].brief).toContain("altered the compiled JavaScript");
  });

  it("does not repair a strictNullChecks fix that changed the JavaScript", async () => {
    const strictNullItem: WorkItem = {
      ...item,
      flag: "strictNullChecks",
    };
    const { deps: deps2 } = scriptedDeps(
      [turnResult("ok", ["lib/a.ts"])],
      [makeView("B", { jsChanged: true, jsDiff: "-a\n+b" })]
    );
    const res2 = await runFixLoop(deps2, { ...options, item: strictNullItem });
    expect(res2.status).toBe("proved");
    expect(res2.rounds.length).toBe(1);
  });

  it("retries once with a no-change brief, then proves the change", async () => {
    const { deps, calls } = scriptedDeps(
      [turnResult("ok", []), turnResult("ok", ["lib/a.ts"])],
      [makeView("A")]
    );
    const res = await runFixLoop(deps, options);
    expect(res.status).toBe("proved");
    expect(res.rounds[0].tier).toBe("NOCHANGE");
    expect(res.rounds[1].purpose).toBe("no-change");
    expect(calls[1].brief).toContain("without changing any file");
  });

  it("gives up after two turns without a change", async () => {
    const { deps: deps2 } = scriptedDeps(
      [turnResult("ok", []), turnResult("ok", [])],
      []
    );
    const res2 = await runFixLoop(deps2, options);
    expect(res2.status).toBe("no-change");
    expect(res2.rounds.length).toBe(2);
  });

  it("stops without a change when the provider fails", async () => {
    const { deps } = scriptedDeps(
      [turnResult("rate_limited", [], 4, true)],
      []
    );
    const res = await runFixLoop(deps, options);
    expect(res.status).toBe("tirion-failed");
    expect(res.stopKind).toBe("rate_limited");
    expect(res.daily).toBe(true);
    expect(res.rounds.length).toBe(1);
  });

  it("keeps a proved change when the turn timed out and does not repair it", async () => {
    const { deps } = scriptedDeps(
      [turnResult("timed_out", ["lib/a.ts"])],
      [makeView("B", { guardReasons: ["new non-null assertion (!): 0 -> 1"] })]
    );
    const res2 = await runFixLoop(deps, options);
    expect(res2.status).toBe("proved");
    expect(res2.stopKind).toBe("timed_out");
    expect(res2.rounds.length).toBe(1);
  });

  it("treats shortcut and noImplicitAny fixes as types-only", () => {
    const shortcutItem: WorkItem = { ...item, job: "shortcut" };
    const ratchetAny: WorkItem = { ...item, job: "ratchet", flag: "noImplicitAny" };
    const ratchetNull: WorkItem = { ...item, job: "ratchet", flag: "strictNullChecks" };
    const sonarItem: WorkItem = { ...item, job: "sonar" };

    expect(typesOnly(shortcutItem)).toBe(true);
    expect(typesOnly(ratchetAny)).toBe(true);
    expect(typesOnly(ratchetNull)).toBe(false);
    expect(typesOnly(sonarItem)).toBe(false);
  });

  it("starts with the brief it is given", async () => {
    const { deps, calls } = scriptedDeps(
      [turnResult("ok", ["lib/a.ts"])],
      [makeView("A")]
    );
    const res = await runFixLoop(deps, { ...options, brief: "Fix lib/a.ts as planned." });
    expect(res.status).toBe("proved");
    expect(calls[0].brief).toBe("Fix lib/a.ts as planned.");
  });

  it("repairs extra plain casts but not a clean tier A", () => {
    expect(
      needsRepair(
        item,
        makeView("B", { guardReasons: ["5 new plain casts (more than 3)"] })
      )
    ).toBe(true);
    expect(needsRepair(item, makeView("A"))).toBe(false);
  });
});
