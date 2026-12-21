import fs from 'fs';
import path from 'path';
import { sha256Hex, canonicalJson } from '../util/hash.js';
import { type Clock, systemClock, formatIst } from '../util/time.js';
import { type Redactor } from '../util/redact.js';

export type EventType = 
  | "night.start" | "night.resume" | "process.stopped" | "step.start" | "step.done" 
  | "handoff" | "tirion.session" | "proof.result" | "pr.opened" | "checks.result" 
  | "gate.result" | "repair.requested" | "promotion.decision" | "pr.merged" | "item.done" 
  | "heartbeat" | "untouched.reached" | "auto-restart" | "manual" | "report.sent" 
  | "night.end" | "note";

export type RunEvent = { 
  seq: number; 
  ts: string; 
  night: string; 
  item?: string; 
  step?: string; 
  role: string; 
  type: EventType; 
  text: string; 
  data: unknown; 
  prevHash: string; 
  hash: string 
};

export const GENESIS_HASH = "0".repeat(64);

export function hashEvent(event: Omit<RunEvent, "hash">): string {
  return sha256Hex(event.prevHash + canonicalJson(event));
}

export type AppendInput = { 
  role: string; 
  type: EventType; 
  text: string; 
  data?: unknown; 
  item?: string; 
  step?: string 
};

export class RunLog {
  private events: RunEvent[] = [];
  private seq: number = 1;
  private prevHash: string = GENESIS_HASH;
  private timer: NodeJS.Timeout | null = null;
  private readonly eventsPath: string;
  private readonly logPath: string;

  private constructor(
    private readonly runDir: string,
    private readonly night: string,
    private readonly clock: Clock,
    private readonly redactor: Redactor | undefined
  ) {
    this.eventsPath = path.join(runDir, "events.jsonl");
    this.logPath = path.join(runDir, "night-shift.log");
  }

  public static open(runDir: string, night: string, options: { clock?: Clock; redactor?: Redactor } = {}): RunLog {
    fs.mkdirSync(runDir, { recursive: true });
    const log = new RunLog(runDir, night, options.clock ?? systemClock, options.redactor);
    const eventsPath = log.eventsPath;
    const tornPath = eventsPath + '.torn';
    let tornLine: string | undefined;

    if (fs.existsSync(eventsPath)) {
      const content = fs.readFileSync(eventsPath, 'utf8');
      const lines = content.split('\n').filter(l => l.trim() !== '');
      const validLines: RunEvent[] = [];
      
      for (let i = 0; i < lines.length; i++) {
        try {
          validLines.push(JSON.parse(lines[i]));
        } catch (e: unknown) {
          if (i === lines.length - 1) {
            tornLine = lines[i];
            break;
          } else {
            const message = e instanceof Error ? e.message : String(e);
            throw new Error(`Invalid event at line ${i + 1}: ${message}`, { cause: e });
          }
        }
      }
      
      log.events = validLines;
      if (validLines.length > 0) {
        const last = validLines[validLines.length - 1];
        log.seq = last.seq + 1;
        log.prevHash = last.hash;
      }
      
      if (tornLine !== undefined) {
        fs.appendFileSync(tornPath, tornLine + '\n');
        const linesToWrite = validLines.map(e => JSON.stringify(e)).join('\n') + '\n';
        fs.writeFileSync(eventsPath, linesToWrite);
        log.append({ role: "runlog", type: "note", text: "torn last line moved to events.jsonl.torn" });
      }
    }
    return log;
  }

  public append(input: AppendInput): RunEvent {
    const ts = this.clock.now().toISOString();
    const data = this.redactor ? this.redactor.redactValue(input.data ?? null) : (input.data ?? null);
    const text = this.redactor ? this.redactor.redact(input.text) : input.text;

    const eventWithoutHash: Omit<RunEvent, "hash"> = {
      seq: this.seq,
      ts,
      night: this.night,
      ...input,
      text,
      data,
      prevHash: this.prevHash
    };
    
    // Remove undefined optional properties
    if (eventWithoutHash.item === undefined) delete eventWithoutHash.item;
    if (eventWithoutHash.step === undefined) delete eventWithoutHash.step;

    const event: RunEvent = { ...eventWithoutHash, hash: hashEvent(eventWithoutHash) };

    fs.appendFileSync(this.eventsPath, JSON.stringify(event) + "\n");
    fs.appendFileSync(this.logPath, formatIst(new Date(event.ts)) + "  [" + event.role + "]  " + event.text + "\n");

    this.events.push(event);
    this.seq++;
    this.prevHash = event.hash;
    return event;
  }

  public processStopped(lastEventTs: string): RunEvent {
    return this.append({ 
      role: "supervisor", 
      type: "process.stopped", 
      text: "process stopped (last event at " + formatIst(new Date(lastEventTs)) + ")" 
    });
  }

  public pickedUpAgain(step: number, of: number, item?: string): RunEvent {
    return this.append({
      role: "supervisor",
      type: "night.resume",
      text: "picked up again from step " + step + " of " + of,
      item
    });
  }

  public qualityGate(passed: boolean, conditions: readonly string[]): RunEvent {
    return this.append({
      role: "gatekeeper",
      type: "gate.result",
      text: passed ? "quality gate: PASSED" : "quality gate: FAILED (" + conditions.join(", ") + ")",
      data: { passed, conditions }
    });
  }

  public morningReportSent(url: string): RunEvent {
    return this.append({
      role: "reporter",
      type: "report.sent",
      text: "morning report sent: " + url
    });
  }

  public startHeartbeat(intervalMs = 300000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.append({ role: "supervisor", type: "heartbeat", text: "heartbeat" });
    }, intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public get lastEvent(): RunEvent | undefined {
    return this.events.length > 0 ? this.events[this.events.length - 1] : undefined;
  }
}
