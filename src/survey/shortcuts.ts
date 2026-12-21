import fs from "node:fs";
import path from "node:path";
import type { TsModule } from "../prove/load-ts.js";
import { findShortcuts, type Shortcut } from "../prove/guard.js";
import { git } from "../git/worktree.js";
import { byCodeUnit } from "../util/text.js";

export type AgedShortcut = Shortcut & { ageDays: number };
export type FileShortcuts = { path: string; shortcuts: AgedShortcut[] };

export function parseBlameTimes(porcelain: string): Map<number, number> {
  const result = new Map<number, number>();
  const lines = porcelain.split(/\r?\n/);
  let currentSha = "";
  let currentFinalLine = 0;
  const shaToTime = new Map<string, number>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^[0-9a-f]{40,64}\s/.test(line)) {
      const parts = line.split(/\s+/);
      if (parts.length >= 3) {
        currentSha = parts[0];
        currentFinalLine = Number.parseInt(parts[2], 10);
      }
    } else if (line.startsWith("author-time ")) {
      const timeStr = line.slice("author-time ".length).trim();
      const t = Number.parseInt(timeStr, 10);
      if (!Number.isNaN(t)) {
        shaToTime.set(currentSha, t);
      }
    } else if (line.startsWith("\t")) {
      const t = shaToTime.get(currentSha);
      if (t !== undefined && !Number.isNaN(currentFinalLine)) {
        result.set(currentFinalLine, t);
      }
    }
  }
  return result;
}

export async function blameTimes(repoDir: string, relPath: string): Promise<Map<number, number>> {
  const output = await git(repoDir, ["blame", "--porcelain", "--", relPath]);
  return parseBlameTimes(output);
}

export async function surveyShortcuts(
  tsm: TsModule,
  repoDir: string,
  files: readonly string[],
  now: number = Date.now()
): Promise<FileShortcuts[]> {
  const sortedFiles = [...files].sort(byCodeUnit);
  const fileShortcutsList: FileShortcuts[] = [];

  for (const rel of sortedFiles) {
    const abs = path.join(repoDir, rel);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, "utf8");
    const found = findShortcuts(tsm, rel, text);
    if (found.length === 0) continue;

    const times = await blameTimes(repoDir, rel);
    const aged: AgedShortcut[] = [];

    for (const s of found) {
      const time = times.get(s.line);
      const ageDays = time !== undefined ? Math.max(0, Math.floor((now / 1000 - time) / 86400)) : 0;
      aged.push({ ...s, ageDays });
    }

    aged.sort((a, b) => {
      if (a.ageDays !== b.ageDays) return a.ageDays - b.ageDays;
      return a.line - b.line;
    });

    fileShortcutsList.push({
      path: rel,
      shortcuts: aged,
    });
  }

  fileShortcutsList.sort((a, b) => {
    const minA = a.shortcuts.length > 0 ? a.shortcuts[0].ageDays : 0;
    const minB = b.shortcuts.length > 0 ? b.shortcuts[0].ageDays : 0;
    if (minA !== minB) return minA - minB;
    return a.path.localeCompare(b.path);
  });

  return fileShortcutsList;
}
