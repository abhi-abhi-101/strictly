export type ChildExit = { code: number | null; signal: NodeJS.Signals | null };
export type Child = { exited: Promise<ChildExit>; kill: (signal: NodeJS.Signals) => void };
export type SupervisorDeps = { start: () => Child; sleep: (ms: number) => Promise<void>; note: (type: "auto-restart" | "manual", text: string) => void };
export type SupervisorOptions = { maxRestarts: number; backoffMs: readonly number[] };
export type SupervisorResult = { exitCode: number; restarts: number; stoppedBy: NodeJS.Signals | undefined };
export type Supervisor = { done: Promise<SupervisorResult>; stop: (signal: NodeJS.Signals) => void };

export const FINAL_CODES: readonly number[] = [0, 2, 3];

export function exitText(exit: ChildExit): string {
  return exit.signal !== null ? "signal " + exit.signal : "exit code " + String(exit.code);
}

export function stopCode(signal: NodeJS.Signals): number {
  return signal === "SIGINT" ? 130 : 143;
}

export function supervise(deps: SupervisorDeps, options: SupervisorOptions): Supervisor {
  let current: Child | undefined;
  let stoppedBy: NodeJS.Signals | undefined;

  const done = (async () => {
    let restarts = 0;
    while (true) {
      if (stoppedBy !== undefined) {
        deps.note("manual", "human stop (" + stoppedBy + ")");
        return { exitCode: stopCode(stoppedBy), restarts, stoppedBy };
      }

      current = deps.start();
      const exit = await current.exited;
      current = undefined;

      if (stoppedBy !== undefined) {
        deps.note("manual", "human stop (" + stoppedBy + ")");
        return { exitCode: stopCode(stoppedBy), restarts, stoppedBy };
      }

      if (exit.code !== null && FINAL_CODES.includes(exit.code)) {
        return { exitCode: exit.code, restarts, stoppedBy: undefined };
      }

      if (restarts >= options.maxRestarts) {
        deps.note("auto-restart", "gave up after " + restarts + " restarts: the shift stopped with " + exitText(exit));
        return { exitCode: exit.code ?? 1, restarts, stoppedBy: undefined };
      }

      restarts += 1;
      deps.note("auto-restart", "restart " + restarts + " of " + options.maxRestarts + " after the shift stopped with " + exitText(exit));
      await deps.sleep(options.backoffMs[Math.min(restarts - 1, options.backoffMs.length - 1)] ?? 0);
    }
  })();

  return {
    done,
    stop: (signal: NodeJS.Signals) => {
      stoppedBy = signal;
      current?.kill(signal);
    },
  };
}
