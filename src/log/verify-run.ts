import fs from 'fs';
import { type RunEvent, GENESIS_HASH, hashEvent } from './runlog.js';
import { formatIst } from '../util/time.js';

export type CheckResult = { name: string; pass: boolean; detail: string };
export type VerifyRunReport = { 
  runDir: string; 
  events: number; 
  checks: CheckResult[]; 
  untouchedMs: number; 
  untouchedFrom?: string; 
  untouchedTo?: string; 
  pass: boolean 
};

export function verifyRun(runDir: string, options: { untouchedHours?: number; maxGapMinutes?: number } = {}): VerifyRunReport {
  const untouchedHours = options.untouchedHours ?? 6;
  const maxGapMinutes = options.maxGapMinutes ?? 15;
  const eventsPath = `${runDir}/events.jsonl`;
  const report: VerifyRunReport = { runDir, events: 0, checks: [], untouchedMs: 0, pass: true };

  // every line parses
  if (!fs.existsSync(eventsPath)) {
    report.checks.push({ name: "events readable", pass: false, detail: "file not found" });
    report.pass = false;
    return report;
  }
  const lines = fs.readFileSync(eventsPath, 'utf8').split('\n').filter(Boolean);
  const events: RunEvent[] = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      events.push(JSON.parse(lines[i]));
    } catch {
      report.checks.push({ name: "events readable", pass: false, detail: `line ${i + 1} not readable` });
      report.pass = false;
      break;
    }
  }
  if (events.length === 0) {
    report.checks.push({ name: "events readable", pass: false, detail: "no events" });
    report.pass = false;
    return report;
  }
  report.events = events.length;
  if (report.checks.length === 0) report.checks.push({ name: "events readable", pass: true, detail: `${events.length} events` });

  // the hash chain is intact
  let chainOk = true;
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const { hash, ...eNoHash } = e;
    if (e.prevHash !== prevHash) {
      report.checks.push({ name: "chain intact", pass: false, detail: `broken at seq ${e.seq}: prevHash does not match` });
      chainOk = false; break;
    }
    if (hash !== hashEvent(eNoHash)) {
      report.checks.push({ name: "chain intact", pass: false, detail: `broken at seq ${e.seq}: hash does not match` });
      chainOk = false; break;
    }
    prevHash = hash;
  }
  if (chainOk) report.checks.push({ name: "chain intact", pass: true, detail: "all hashes valid" });
  else report.pass = false;

  // seq has no holes
  let seqOk = true;
  for (let i = 0; i < events.length; i++) {
    if (events[i].seq !== i + 1) {
      report.checks.push({ name: "seq contiguous", pass: false, detail: `wrong seq at index ${i}` });
      seqOk = false; break;
    }
  }
  if (seqOk) report.checks.push({ name: "seq contiguous", pass: true, detail: "seqs valid" });
  else report.pass = false;

  // timestamps never go backwards
  let timeOk = true;
  for (let i = 1; i < events.length; i++) {
    if (Date.parse(events[i].ts) < Date.parse(events[i-1].ts)) {
      report.checks.push({ name: "timestamps monotonic", pass: false, detail: `at seq ${events[i].seq}` });
      timeOk = false; break;
    }
  }
  if (timeOk) report.checks.push({ name: "timestamps monotonic", pass: true, detail: "times valid" });
  else report.pass = false;

  // the longest untouched span
  let longestSpanMs = 0;
  let longestSpanRange: { from: Date; to: Date } | undefined;
  
  let currentStart = new Date(events[0].ts);
  let currentLast = currentStart;
  
  for (let i = 1; i < events.length; i++) {
    const ts = new Date(events[i].ts);
    const prev = new Date(events[i-1].ts);
    const gap = (ts.getTime() - prev.getTime()) / 60000;
    
    if (gap > maxGapMinutes || events[i-1].type === "manual") {
      const span = currentLast.getTime() - currentStart.getTime();
      if (span > longestSpanMs) {
        longestSpanMs = span;
        longestSpanRange = { from: currentStart, to: currentLast };
      }
      currentStart = ts;
    }
    currentLast = ts;
  }
  const span = currentLast.getTime() - currentStart.getTime();
  if (span > longestSpanMs) {
    longestSpanMs = span;
    longestSpanRange = { from: currentStart, to: currentLast };
  }

  report.untouchedMs = longestSpanMs;
  if (longestSpanRange) {
    report.untouchedFrom = longestSpanRange.from.toISOString();
    report.untouchedTo = longestSpanRange.to.toISOString();
    const h = Math.floor(longestSpanMs / 3600000);
    const m = Math.floor((longestSpanMs % 3600000) / 60000);
    const detail = `${h}h ${m}m from ${formatIst(longestSpanRange.from)} to ${formatIst(longestSpanRange.to)}`;
    if (longestSpanMs >= untouchedHours * 3600000) {
      report.checks.push({ name: "untouched span", pass: true, detail });
    } else {
      report.checks.push({ name: "untouched span", pass: false, detail: `${detail} (needs ${untouchedHours}h)` });
      report.pass = false;
    }
  } else {
    report.checks.push({ name: "untouched span", pass: false, detail: "no span" });
    report.pass = false;
  }

  return report;
}

export function formatReport(report: VerifyRunReport): string {
  const lines = report.checks.map(c => `${c.pass ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
  lines.push(`verify-run: ${report.pass ? "PASS" : "FAIL"}`);
  return lines.join('\n');
}
