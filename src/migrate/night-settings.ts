import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { git } from "../git/worktree.js";
import { byCodeUnit } from "../util/text.js";

export const AUTH_TABLE = "[provider_profiles.google.authentication.primary]";

export const STATIC_DENY: readonly string[] = [
  "Read(.env)",
  "Search(.env)",
  "Edit(.env)",
  "Read(~/.ssh/**)",
  "Search(~/.ssh/**)",
  "Read(~/.config/strictly/**)",
  "Search(~/.config/strictly/**)",
  "Edit(.github/**)",
];

export function extractTomlTable(text: string, header: string): string | undefined {
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  let idx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === header) {
      idx = i;
      break;
    }
  }
  if (idx === -1) return undefined;

  const result: string[] = [];
  for (let i = idx; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (i > idx && trimmed.startsWith("[")) {
      break;
    }
    result.push(lines[i]);
  }

  while (result.length > 0 && result[result.length - 1].trim() === "") {
    result.pop();
  }

  return result.join("\n");
}

export function tomlString(value: string): string {
  return JSON.stringify(value);
}

export function denyEditsFor(tracked: readonly string[], allow: readonly string[]): string[] {
  const allowSet = new Set(allow);
  const denySet = new Set<string>();
  for (const f of tracked) {
    if (!allowSet.has(f)) {
      denySet.add(f);
    }
  }
  return Array.from(denySet).sort(byCodeUnit);
}

export function permissionsText(allowEdits: readonly string[], denyEdits: readonly string[]): string {
  const lines: string[] = [];
  lines.push("[permissions]");
  lines.push("allow = [" + allowEdits.map((p) => tomlString("Edit(" + p + ")")).join(", ") + "]");
  lines.push("deny = [");
  for (const entry of STATIC_DENY) {
    lines.push("  " + tomlString(entry) + ",");
  }
  for (const p of denyEdits) {
    lines.push("  " + tomlString("Edit(" + p + ")") + ",");
  }
  lines.push("]");
  lines.push("");
  lines.push("[permissions.shell_sandbox]");
  lines.push("mode = \"required\"");
  lines.push("hide_credentials_from_commands = true");
  return lines.join("\n") + "\n";
}

export function nightSettingsText(input: {
  base: string;
  auth: string;
  allowEdits: readonly string[];
  denyEdits: readonly string[];
}): string {
  const baseClean = input.base.trimEnd();
  return baseClean + "\n\n" + permissionsText(input.allowEdits, input.denyEdits) + "\n" + input.auth.trim() + "\n";
}

export function expandHome(p: string, home: string = os.homedir()): string {
  if (p === "~") return home;
  if (p.startsWith("~/")) {
    return path.join(home, p.slice(2));
  }
  return p;
}

export async function trackedFiles(worktree: string): Promise<string[]> {
  const stdout = await git(worktree, ["ls-files", "-z"]);
  if (!stdout) return [];
  const files = stdout.split("\0").filter((f) => f.length > 0);
  files.sort(byCodeUnit);
  return files;
}

export type WriteSettingsInput = {
  stateDir: string;
  itemId: string;
  basePath: string;
  authFrom: string;
  allowEdits: readonly string[];
  denyEdits: readonly string[];
};

export function writeNightSettings(input: WriteSettingsInput): string {
  const base = fs.readFileSync(input.basePath, "utf8");
  const authPath = expandHome(input.authFrom);
  const missing = "Tirion key settings not found in " + authPath + ": copy the " + AUTH_TABLE + " block of your Tirion settings there";
  if (!fs.existsSync(authPath)) {
    throw new Error(missing);
  }
  const authTable = extractTomlTable(fs.readFileSync(authPath, "utf8"), AUTH_TABLE);
  if (authTable === undefined) {
    throw new Error(missing);
  }

  const dir = path.join(input.stateDir, "tirion");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, input.itemId.replace(/[^A-Za-z0-9._-]/g, "_") + ".toml");

  const content = nightSettingsText({
    base,
    auth: authTable,
    allowEdits: input.allowEdits,
    denyEdits: input.denyEdits,
  });

  fs.writeFileSync(file, content, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}
