import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { RunLog, hashEvent, GENESIS_HASH, type RunEvent } from '../../src/log/runlog.js';
import { verifyRun, formatReport } from '../../src/log/verify-run.js';

describe('verifyRun', () => {
  let tmpDir: string;
  let i = 0;
  const clock = { now: () => new Date(Date.parse("2026-12-21T15:30:00Z") + i++ * 300000) };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-verify-"));
    i = 0;
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true });
  });

  it('verifies 80 events', () => {
    const log = RunLog.open(tmpDir, 'night1', { clock });
    for (let j = 0; j < 80; j++) log.append({ role: 'm', type: 'note', text: 'a' });
    const report = verifyRun(tmpDir, { untouchedHours: 6 });
    expect(report.pass).toBe(true);
    expect(formatReport(report)).toContain("verify-run: PASS");
  });

  it('fails chain intact on edited line', () => {
    const log = RunLog.open(tmpDir, 'night1', { clock });
    for (let j = 0; j < 80; j++) log.append({ role: 'm', type: 'note', text: 'a' });
    
    const lines = fs.readFileSync(path.join(tmpDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean);
    const event = JSON.parse(lines[9]);
    event.text = 'edited';
    lines[9] = JSON.stringify(event);
    fs.writeFileSync(path.join(tmpDir, 'events.jsonl'), lines.join('\n') + '\n');
    
    const report = verifyRun(tmpDir);
    expect(report.pass).toBe(false);
    expect(report.checks.find(c => c.name === "chain intact")?.detail).toContain("seq 10");
  });

  it('fails seq contiguous on deleted line', () => {
    const log = RunLog.open(tmpDir, 'night1', { clock });
    for (let j = 0; j < 80; j++) log.append({ role: 'm', type: 'note', text: 'a' });
    
    const lines = fs.readFileSync(path.join(tmpDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean);
    lines.splice(19, 1);
    fs.writeFileSync(path.join(tmpDir, 'events.jsonl'), lines.join('\n') + '\n');
    
    const report = verifyRun(tmpDir);
    expect(report.pass).toBe(false);
    expect(report.checks.find(c => c.name === "seq contiguous")?.pass).toBe(false);
  });

  it('fails untouched span', () => {
    const log = RunLog.open(tmpDir, 'night1', { clock });
    for (let j = 0; j < 40; j++) log.append({ role: 'm', type: 'note', text: 'a' });
    log.append({ role: 'm', type: 'manual', text: 'm' });
    for (let j = 0; j < 39; j++) log.append({ role: 'm', type: 'note', text: 'a' });
    
    const report = verifyRun(tmpDir, { untouchedHours: 6 });
    expect(report.pass).toBe(false);
    expect(report.checks.find(c => c.name === "untouched span")?.detail).toContain("(needs 6h)");
  });

  it('splits span on large gap', () => {
    const log = RunLog.open(tmpDir, 'night1', { clock });
    for (let j = 0; j < 40; j++) log.append({ role: 'm', type: 'note', text: 'a' });
    // gap of 20m
    i += 4; 
    for (let j = 0; j < 40; j++) log.append({ role: 'm', type: 'note', text: 'a' });
    
    const report = verifyRun(tmpDir, { maxGapMinutes: 15 });
    expect(report.pass).toBe(false); // spans now < 6h
  });

  it('fails missing events file', () => {
    const report = verifyRun(tmpDir);
    expect(report.pass).toBe(false);
    expect(report.checks[0].detail).toBe("file not found");
  });

  it('fails timestamps monotonic', () => {
    function sealed(event: Omit<RunEvent, "hash">): RunEvent {
      return { ...event, hash: hashEvent(event) };
    }

    const e1 = sealed({
      seq: 1,
      ts: "2026-12-21T16:05:00.000Z",
      night: "n",
      role: "m",
      type: "note",
      text: "a",
      data: null,
      prevHash: GENESIS_HASH
    });

    const e2 = sealed({
      seq: 2,
      ts: "2026-12-21T16:00:00.000Z",
      night: "n",
      role: "m",
      type: "note",
      text: "a",
      data: null,
      prevHash: e1.hash
    });
    
    fs.writeFileSync(path.join(tmpDir, 'events.jsonl'), JSON.stringify(e1) + '\n' + JSON.stringify(e2) + '\n');
    
    const report = verifyRun(tmpDir);
    expect(report.pass).toBe(false);
    expect(report.checks.find(c => c.name === "chain intact")?.pass).toBe(true);
    expect(report.checks.find(c => c.name === "timestamps monotonic")?.pass).toBe(false);
  });
});
