import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { RunLog, GENESIS_HASH } from '../../src/log/runlog.js';
import { Redactor } from '../../src/util/redact.js';

describe('RunLog', () => {
  let tmpDir: string;
  let i = 0;
  const clock = { now: () => new Date(Date.parse("2026-12-21T16:00:00Z") + i++ * 1000) };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-runlog-"));
    i = 0;
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true });
  });

  it('should append events and log properly', () => {
    const log = RunLog.open(tmpDir, 'night1', { clock });
    log.append({ role: 'migrator', type: 'step.start', text: 'test 1' });
    log.append({ role: 'migrator', type: 'step.start', text: 'test 2' });
    log.append({ role: 'migrator', type: 'step.start', text: 'test 3' });

    const events = fs.readFileSync(path.join(tmpDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
    expect(events.length).toBe(3);
    expect(events[0].seq).toBe(1);
    expect(events[0].prevHash).toBe(GENESIS_HASH);
    expect(events[1].prevHash).toBe(events[0].hash);
    expect(events[2].prevHash).toBe(events[1].hash);

    const logContent = fs.readFileSync(path.join(tmpDir, 'night-shift.log'), 'utf8');
    expect(logContent.startsWith("2026-12-21 21:30:00 IST  [migrator]  test 1")).toBe(true);
  });

  it('should continue sequence across opens', () => {
    const log1 = RunLog.open(tmpDir, 'night1', { clock });
    log1.append({ role: 'm', type: 'note', text: 'a' });
    
    const log2 = RunLog.open(tmpDir, 'night1', { clock });
    const last = log1.lastEvent;
    if (!last) throw new Error("lastEvent missing");
    const event = log2.append({ role: 'm', type: 'note', text: 'b' });
    expect(event.seq).toBe(2);
    expect(event.prevHash).toBe(last.hash);
  });

  it('should handle torn files', () => {
    fs.writeFileSync(path.join(tmpDir, 'events.jsonl'), '{"seq":1,"hash":"h1"}\n{"seq":2,"hash":"h2"}\n{"seq":3,"ts":');
    const log1 = RunLog.open(tmpDir, 'night1', { clock });
    expect(fs.existsSync(path.join(tmpDir, 'events.jsonl.torn'))).toBe(true);
    const last1 = log1.lastEvent;
    if (!last1) throw new Error("lastEvent missing");
    expect(last1.type).toBe('note'); // the note from open()
    expect(last1.seq).toBe(3);
    
    const count1 = fs.readFileSync(path.join(tmpDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).length;

    // Third open
    const log2 = RunLog.open(tmpDir, 'night1', { clock });
    const count2 = fs.readFileSync(path.join(tmpDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).length;
    expect(count2).toBe(count1);
    expect(log2.lastEvent?.type).toBe('note'); 
  });

  it('should redact secrets', () => {
    const redactor = new Redactor(["supersecretvalue123"]);
    const log = RunLog.open(tmpDir, 'night1', { clock, redactor });
    log.append({ role: 'm', type: 'note', text: 'token supersecretvalue123', data: { k: 'supersecretvalue123' } });
    
    const eventsContent = fs.readFileSync(path.join(tmpDir, 'events.jsonl'), 'utf8');
    const logContent = fs.readFileSync(path.join(tmpDir, 'night-shift.log'), 'utf8');
    expect(eventsContent).not.toContain("supersecretvalue123");
    expect(logContent).not.toContain("supersecretvalue123");
  });

  it('should handle specific phrases', () => {
    const log = RunLog.open(tmpDir, 'night1', { clock });
    expect(log.pickedUpAgain(3, 6).text).toBe("picked up again from step 3 of 6");
    expect(log.qualityGate(true, []).text).toBe("quality gate: PASSED");
    expect(log.qualityGate(false, ["coverage 61% < 80%"]).text).toBe("quality gate: FAILED (coverage 61% < 80%)");
    expect(log.morningReportSent("https://x").text).toBe("morning report sent: https://x");
    expect(log.processStopped("2026-12-21T16:00:00Z").text).toBe("process stopped (last event at 2026-12-21 21:30:00 IST)");
  });

  it('should heartbeat', async () => {
    const log = RunLog.open(tmpDir, 'night1', { clock });
    log.startHeartbeat(20);
    await new Promise(r => setTimeout(r, 90));
    log.stop();
    const events = fs.readFileSync(path.join(tmpDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean);
    expect(events.length).toBeGreaterThanOrEqual(2);
  });
});
