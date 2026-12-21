import { describe, it, expect } from "vitest";
import type { RunEvent, EventType } from "../../src/log/runlog.js";
import type { PlugEvidence } from "../../src/tools/plug-check.js";
import {
  checklistText,
  plugChecks,
  verdictLine,
} from "../../src/tools/plug-check.js";

function event(
  type: EventType,
  text: string,
  item?: string,
  step?: string,
): RunEvent {
  return {
    seq: 1,
    ts: "2026-01-05T21:00:00.000Z",
    night: "2026-01-05",
    ...(item ? { item } : {}),
    ...(step ? { step } : {}),
    role: "supervisor",
    type,
    text,
    data: null,
    prevHash: "0".repeat(64),
    hash: "1".repeat(64),
  };
}

const A = "ratchet:noImplicitAny:src/a.ts";
const B = "ratchet:noImplicitAny:src/b.ts";

function steps(item: string, names: readonly string[]): RunEvent[] {
  const evs: RunEvent[] = [];
  for (const name of names) {
    evs.push(event("step.start", name, item, name));
    evs.push(event("step.done", name, item, name));
  }
  return evs;
}

function good(): PlugEvidence {
  const evs: RunEvent[] = [
    ...steps(A, ["survey", "brief"]),
    event("step.start", "fix", A, "fix"),
    event("process.stopped", "process stopped at 21:04"),
    event("night.resume", "picked up again from step 3 of 6", A),
    event("step.done", "fix", A, "fix"),
    ...steps(A, ["prove", "gate", "promote"]),
    ...steps(B, ["survey", "brief", "fix", "prove", "gate", "promote"]),
  ];

  return {
    events: evs,
    verify: {
      runDir: "r",
      events: 30,
      checks: [
        { name: "events readable", pass: true, detail: "ok" },
        { name: "chain intact", pass: true, detail: "ok" },
        { name: "seq contiguous", pass: true, detail: "ok" },
        { name: "timestamps monotonic", pass: true, detail: "ok" },
        { name: "untouched span", pass: false, detail: "short" },
      ],
      untouchedMs: 0,
      pass: false,
    },
    forge: {
      prs: [
        {
          number: 1,
          state: "open",
          title: "t1",
          html_url: "url1",
          head: { ref: "strictly/a", sha: "abc" },
          base: { ref: "main" },
          body: "b",
          labels: [],
        },
        {
          number: 2,
          state: "open",
          title: "t2",
          html_url: "url2",
          head: { ref: "strictly/b", sha: "def" },
          base: { ref: "main" },
          body: "b",
          labels: [],
        },
      ],
      issues: [],
      comments: [],
    },
    outcomes: {
      [A]: "needs_human",
      [B]: "issue",
    },
    interrupted: {
      item: A,
      step: 3,
    },
  };
}

describe("plug check", () => {
  it("passes a night that recovered cleanly", () => {
    const checks = plugChecks(good());
    expect(checks.length).toBe(7);
    for (const c of checks) {
      expect(c.pass).toBe(true);
    }
    expect(verdictLine(checks)).toBe("PLUG TEST: PASS");
  });

  it("fails when the log never says the process stopped", () => {
    const ev = good();
    const filtered = ev.events.filter((x) => x.type !== "process.stopped");
    const checks = plugChecks({ ...ev, events: filtered });
    expect(checks[0]?.pass).toBe(false);
    expect(checks[0]?.detail).toBe("no process.stopped event");
    expect(verdictLine(checks)).toBe("PLUG TEST: FAIL (1 check)");
  });

  it("fails when a finished step started again", () => {
    const ev = good();
    const modifiedEvents = [...ev.events, event("step.start", "survey", A, "survey")];
    const checks = plugChecks({ ...ev, events: modifiedEvents });
    expect(checks[2]?.pass).toBe(false);
    expect(checks[2]?.detail).toContain("survey started 2 times");
  });

  it("fails when a step finished twice", () => {
    const ev = good();
    const modifiedEvents = [...ev.events, event("step.done", "gate", B, "gate")];
    const checks = plugChecks({ ...ev, events: modifiedEvents });
    expect(checks[3]?.pass).toBe(false);
    expect(checks[3]?.detail).toBe("ran twice: " + B + " gate");
  });

  it("fails when an item got two pull requests", () => {
    const ev = good();
    const prs = [
      ev.forge.prs[0],
      {
        ...ev.forge.prs[1],
        head: { ref: "strictly/a", sha: "xyz" },
      },
    ];
    const checks = plugChecks({ ...ev, forge: { ...ev.forge, prs } });
    expect(checks[4]?.pass).toBe(false);
    expect(checks[4]?.detail).toBe("two pull requests for: strictly/a");
  });

  it("ignores the untouched span but not the chain", () => {
    const ev = good();
    const checksGood = plugChecks(ev);
    expect(checksGood[5]?.pass).toBe(true);

    const badVerify = {
      ...ev.verify,
      checks: ev.verify.checks.map((c) =>
        c.name === "chain intact" ? { ...c, pass: false } : c,
      ),
    };
    const checksBad = plugChecks({ ...ev, verify: badVerify });
    expect(checksBad[5]?.pass).toBe(false);
    expect(checksBad[5]?.detail).toBe("failed: chain intact");
  });

  it("fails when an item has no outcome", () => {
    const ev = good();
    const checksMissing = plugChecks({
      ...ev,
      outcomes: { [A]: "needs_human", [B]: undefined },
    });
    expect(checksMissing[6]?.pass).toBe(false);
    expect(checksMissing[6]?.detail).toContain(B + ": open");

    const checksEmpty = plugChecks({ ...ev, outcomes: {} });
    expect(checksEmpty[6]?.pass).toBe(false);
    expect(checksEmpty[6]?.detail).toBe("no items");
  });

  it("writes one line per check", () => {
    const text = checklistText(plugChecks(good()));
    const lines = text.trimEnd().split("\n");
    expect(lines.length).toBe(7);
    for (const line of lines) {
      expect(line.startsWith("PASS  ")).toBe(true);
    }
    expect(text.endsWith("\n")).toBe(true);
  });
});
