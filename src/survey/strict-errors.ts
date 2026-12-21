import path from "node:path";
import type { TsModule } from "../prove/load-ts.js";
import { projectDiagnostics } from "../prove/strict-check.js";
import type { StrictFlag } from "../types.js";
import { byCodeUnit } from "../util/text.js";

export type FileErrors = { count: number; codes: Record<string, number>; messages: string[] };
export type FlagSurvey = { flag: StrictFlag; total: number; files: Record<string, FileErrors> };

export function codeOf(message: string): string | undefined {
  const m = message.match(/ (TS\d+) /);
  return m ? m[1] : undefined;
}

export function surveyStrictErrors(
  tsm: TsModule,
  repoDir: string,
  tsconfig: string,
  flags: readonly StrictFlag[]
): FlagSurvey[] {
  const root = path.resolve(repoDir);
  const baseline = projectDiagnostics(tsm, root, tsconfig, {});
  const known = new Set(baseline.messages);

  const results: FlagSurvey[] = [];

  for (const flag of flags) {
    const pd = projectDiagnostics(tsm, root, tsconfig, { [flag]: true });
    const fileErrorsMap: Record<string, { count: number; codes: Record<string, number>; messages: string[] }> = {};
    let total = 0;

    for (const msg of pd.messages) {
      if (known.has(msg) || msg.startsWith("<global>")) {
        continue;
      }
      let pathPart: string;
      const colonIdx = msg.indexOf(":");
      const spaceIdx = msg.indexOf(" ");
      if (colonIdx !== -1 && (spaceIdx === -1 || colonIdx < spaceIdx)) {
        pathPart = msg.slice(0, colonIdx);
      } else if (spaceIdx !== -1) {
        pathPart = msg.slice(0, spaceIdx);
      } else {
        pathPart = msg;
      }

      if (!fileErrorsMap[pathPart]) {
        fileErrorsMap[pathPart] = { count: 0, codes: {}, messages: [] };
      }

      const fe = fileErrorsMap[pathPart];
      fe.count++;
      total++;
      const code = codeOf(msg);
      if (code) {
        fe.codes[code] = (fe.codes[code] ?? 0) + 1;
      }
      if (fe.messages.length < 20) {
        fe.messages.push(msg);
      }
    }

    const sortedFiles: Record<string, FileErrors> = {};
    const sortedPaths = Object.keys(fileErrorsMap).sort(byCodeUnit);
    for (const p of sortedPaths) {
      sortedFiles[p] = fileErrorsMap[p];
    }

    results.push({
      flag,
      total,
      files: sortedFiles,
    });
  }

  return results;
}
