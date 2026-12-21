import fs from "node:fs";
import type { RunEvent } from "./runlog.js";

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function isRunEvent(value: unknown): value is RunEvent {
  return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string" && "text" in value && typeof value.text === "string";
}

export function readEvents(file: string): RunEvent[] {
  if (!fs.existsSync(file)) {
    return [];
  }
  const events: RunEvent[] = [];
  for (const line of fs.readFileSync(file, "utf-8").split("\n")) {
    const value = line.trim() === "" ? undefined : parseLine(line);
    if (isRunEvent(value)) {
      events.push(value);
    }
  }
  return events;
}
