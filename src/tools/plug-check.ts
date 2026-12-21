import type { RunEvent } from "../log/runlog.js";
import type { VerifyRunReport } from "../log/verify-run.js";
import type { LocalForgeState } from "../crew/local-forge.js";
import { ITEM_STEPS } from "../crew/state.js";

export type PlugCheck = {
  name: string;
  pass: boolean;
  detail: string;
};

export type PlugEvidence = {
  events: readonly RunEvent[];
  verify: VerifyRunReport;
  forge: LocalForgeState;
  outcomes: Readonly<Record<string, string | undefined>>;
  interrupted: {
    item: string;
    step: number;
  };
};

export const CHAIN_CHECKS: readonly string[] = [
  "events readable",
  "chain intact",
  "seq contiguous",
  "timestamps monotonic",
];

export const OUTCOMES: readonly string[] = [
  "merged",
  "needs_human",
  "issue",
];

function counts(keys: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const k of keys) {
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

function checkStopped(e: PlugEvidence): PlugCheck {
  const ev = e.events.find((x) => x.type === "process.stopped");
  const pass = ev !== undefined;
  const detail = ev ? ev.text : "no process.stopped event";
  return { name: "the log says the process stopped", pass, detail };
}

function checkResume(e: PlugEvidence): PlugCheck {
  const wanted = "picked up again from step " + e.interrupted.step + " of " + ITEM_STEPS.length;
  const ev = e.events.find(
    (x) => x.type === "night.resume" && x.item === e.interrupted.item && x.text === wanted,
  );
  const pass = ev !== undefined;
  const detail = pass ? wanted : "no \"" + wanted + "\" for " + e.interrupted.item;
  return { name: "the item was picked up at the step it stopped in", pass, detail };
}

function checkEarlierSteps(e: PlugEvidence): PlugCheck {
  const targetIndex = e.interrupted.step - 1;
  const earlierStepNames = ITEM_STEPS.slice(0, targetIndex);
  if (earlierStepNames.length === 0) {
    return { name: "the steps it had finished did not run again", pass: true, detail: "no earlier steps" };
  }
  const parts: string[] = [];
  let allPass = true;
  for (const s of earlierStepNames) {
    let n = 0;
    for (const ev of e.events) {
      if (ev.item === e.interrupted.item && ev.type === "step.start" && ev.step === s) {
        n++;
      }
    }
    if (n !== 1) {
      allPass = false;
    }
    parts.push(s + " started " + n + (n === 1 ? " time" : " times"));
  }
  return {
    name: "the steps it had finished did not run again",
    pass: allPass,
    detail: parts.join(", "),
  };
}

function checkFinishedOnce(e: PlugEvidence): PlugCheck {
  const keys: string[] = [];
  for (const ev of e.events) {
    if (ev.type === "step.done" && ev.item && ev.step) {
      keys.push(ev.item + " " + ev.step);
    }
  }
  const m = counts(keys);
  const repeated: string[] = [];
  for (const [k, c] of m.entries()) {
    if (c > 1) {
      repeated.push(k);
    }
  }
  const pass = repeated.length === 0;
  const detail = pass ? "each step finished once" : "ran twice: " + repeated.join(", ");
  return { name: "no finished step ran twice", pass, detail };
}

function checkOnePr(e: PlugEvidence): PlugCheck {
  const m = counts(e.forge.prs.map((pr) => pr.head.ref));
  const repeated: string[] = [];
  for (const [k, c] of m.entries()) {
    if (c > 1) {
      repeated.push(k);
    }
  }
  const pass = repeated.length === 0;
  const detail = pass
    ? e.forge.prs.length + " pull requests, one per branch"
    : "two pull requests for: " + repeated.join(", ");
  return { name: "no item got two pull requests", pass, detail };
}

function checkChain(e: PlugEvidence): PlugCheck {
  const missingOrFailed: string[] = [];
  for (const name of CHAIN_CHECKS) {
    const c = e.verify.checks.find((x) => x.name === name);
    if (!c || !c.pass) {
      missingOrFailed.push(name);
    }
  }
  const pass = missingOrFailed.length === 0;
  const detail = pass ? "chain intact" : "failed: " + missingOrFailed.join(", ");
  return { name: "the run log's hash chain holds", pass, detail };
}

function checkOutcomes(e: PlugEvidence): PlugCheck {
  const entries = Object.entries(e.outcomes);
  if (entries.length === 0) {
    return { name: "every item ended with an outcome", pass: false, detail: "no items" };
  }
  let allValid = true;
  const details: string[] = [];
  for (const [id, status] of entries) {
    if (!status || !OUTCOMES.includes(status)) {
      allValid = false;
    }
    details.push(id + ": " + (status ?? "open"));
  }
  return {
    name: "every item ended with an outcome",
    pass: allValid,
    detail: details.join("; "),
  };
}

export function plugChecks(e: PlugEvidence): PlugCheck[] {
  return [
    checkStopped(e),
    checkResume(e),
    checkEarlierSteps(e),
    checkFinishedOnce(e),
    checkOnePr(e),
    checkChain(e),
    checkOutcomes(e),
  ];
}

export function verdictLine(checks: readonly PlugCheck[]): string {
  let failing = 0;
  for (const c of checks) {
    if (!c.pass) {
      failing++;
    }
  }
  if (failing === 0) {
    return "PLUG TEST: PASS";
  }
  return "PLUG TEST: FAIL (" + failing + (failing === 1 ? " check" : " checks") + ")";
}

export function checklistText(checks: readonly PlugCheck[]): string {
  const lines: string[] = [];
  for (const c of checks) {
    const prefix = c.pass ? "PASS  " : "FAIL  ";
    lines.push(prefix + c.name + ": " + c.detail);
  }
  return lines.join("\n") + "\n";
}
