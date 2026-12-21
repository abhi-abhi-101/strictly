import { describe, it, expect, beforeEach } from "vitest";
import type { Child, ChildExit } from "../../src/crew/supervisor.js";
import { supervise, exitText, stopCode } from "../../src/crew/supervisor.js";

describe("supervisor", () => {
  let notes: { type: string; text: string }[] = [];
  let slept: number[] = [];
  let killed: NodeJS.Signals[] = [];

  beforeEach(() => {
    notes = [];
    slept = [];
    killed = [];
  });

  function scripted(exits: ChildExit[]): { start: () => Child; started: () => number } {
    let callCount = 0;
    return {
      start: () => {
        if (callCount >= exits.length) {
          throw new Error("no more children");
        }
        const exit = exits[callCount++];
        return {
          exited: Promise.resolve(exit),
          kill: (signal) => { killed.push(signal); }
        };
      },
      started: () => callCount
    };
  }

  const sleep = async (ms: number) => { slept.push(ms); };
  const note = (type: "auto-restart" | "manual", text: string) => { notes.push({ type, text }); };

  it("starts the shift again after a crash and after a kill, then stops when the night ends", async () => {
    const { start, started } = scripted([{ code: 1, signal: null }, { code: null, signal: "SIGKILL" }, { code: 0, signal: null }]);
    const s = supervise({ start, sleep, note }, { maxRestarts: 5, backoffMs: [5000, 15000, 30000] });
    const result = await s.done;
    expect(result).toEqual({ exitCode: 0, restarts: 2, stoppedBy: undefined });
    expect(started()).toBe(3);
    expect(slept).toEqual([5000, 15000]);
    expect(notes).toEqual([
      { type: "auto-restart", text: "restart 1 of 5 after the shift stopped with exit code 1" },
      { type: "auto-restart", text: "restart 2 of 5 after the shift stopped with signal SIGKILL" }
    ]);
  });

  it("gives up after the configured number of restarts", async () => {
    const { start, started } = scripted([{ code: 1, signal: null }, { code: 1, signal: null }, { code: 1, signal: null }]);
    const s = supervise({ start, sleep, note }, { maxRestarts: 2, backoffMs: [10] });
    const result = await s.done;
    expect(result.exitCode).toBe(1);
    expect(result.restarts).toBe(2);
    expect(started()).toBe(3);
    expect(slept).toEqual([10, 10]);
    expect(notes[notes.length - 1]).toEqual({ type: "auto-restart", text: "gave up after 2 restarts: the shift stopped with exit code 1" });
  });

  it("does not start a night that another process holds", async () => {
    const { start } = scripted([{ code: 3, signal: null }]);
    const s = supervise({ start, sleep, note }, { maxRestarts: 5, backoffMs: [] });
    const result = await s.done;
    expect(result.exitCode).toBe(3);
    expect(result.restarts).toBe(0);
    expect(notes).toEqual([]);
  });

  it("forwards a stop signal to the shift and logs a person's stop", async () => {
    let resolveExit: (exit: ChildExit) => void;
    const exited = new Promise<ChildExit>((r) => { resolveExit = r; });
    const start = (): Child => ({
      exited,
      kill: (signal) => {
        killed.push(signal);
        resolveExit({ code: null, signal });
      },
    });
    const s = supervise({ start, sleep, note }, { maxRestarts: 5, backoffMs: [] });
    await Promise.resolve();
    s.stop("SIGINT");
    const result = await s.done;
    expect(result).toEqual({ exitCode: 130, restarts: 0, stoppedBy: "SIGINT" });
    expect(killed).toEqual(["SIGINT"]);
    expect(notes).toEqual([{ type: "manual", text: "human stop (SIGINT)" }]);
  });

  it("says how the shift stopped", () => {
    expect(exitText({ code: 1, signal: null })).toBe("exit code 1");
    expect(exitText({ code: null, signal: "SIGTERM" })).toBe("signal SIGTERM");
    expect(stopCode("SIGINT")).toBe(130);
    expect(stopCode("SIGTERM")).toBe(143);
  });
});
