import type { TsModule } from "../prove/load-ts.js";
import type { StrictFlag, WorkItem, SonarIssueRef, ShortcutRef } from "../types.js";
import { isTestFile, type StrictFiles } from "../prove/scope.js";
import { buildImportGraph, dependencyOrder } from "./import-graph.js";
import { surveyStrictErrors, type FlagSurvey } from "./strict-errors.js";
import { surveyShortcuts, type FileShortcuts } from "./shortcuts.js";
import { surveySonarIssues, type SonarSurvey } from "./sonar-issues.js";
import type { SonarClient } from "../sonar/client.js";
import { byCodeUnit } from "../util/text.js";

export const ANNOTATION_CODES: readonly string[] = ["TS7005", "TS7006", "TS7008", "TS7010", "TS7011", "TS7018", "TS7019", "TS7022", "TS7023", "TS7024", "TS7031", "TS7034"];
export const INDEX_CODES: readonly string[] = ["TS7015", "TS7053"];

export function fixabilityGroup(codes: Record<string, number>): 0 | 1 | 2 {
  const keys = Object.keys(codes);
  if (keys.length === 0) return 0;
  let hasIndex = false;
  let indexCount = 0;
  for (const k of keys) {
    if (INDEX_CODES.includes(k)) {
      hasIndex = true;
      indexCount += codes[k];
    } else if (!ANNOTATION_CODES.includes(k)) {
      return 2;
    }
  }
  if (!hasIndex) return 0;
  if (indexCount <= 3) return 1;
  return 2;
}

export function isGeneratedFile(p: string): boolean {
  return p.includes("/generated/") || p.endsWith(".generated.ts");
}

export type SurveyInput = {
  tsm: TsModule;
  repoDir: string;
  tsconfig: string;
  flags: readonly StrictFlag[];
  strictFiles: StrictFiles;
  jobs: { ratchet: boolean; shortcut: boolean; sonar: boolean };
  sonar?: { client: Pick<SonarClient, "searchIssues">; projectKey: string; rules: readonly string[] };
  openPrPaths?: ReadonlySet<string>;
  now?: number;
};

export type SurveyResult = {
  items: WorkItem[];
  strict: FlagSurvey[];
  shortcuts: FileShortcuts[];
  sonar: SonarSurvey | undefined;
  order: string[];
};

export async function survey(input: SurveyInput): Promise<SurveyResult> {
  const { tsm, repoDir, tsconfig, flags, strictFiles, jobs, sonar: sonarConfig, openPrPaths, now = Date.now() } = input;

  const graph = buildImportGraph(tsm, repoDir, tsconfig);
  const order = dependencyOrder(graph);
  const rankMap = new Map<string, number>();
  for (let i = 0; i < order.length; i++) {
    rankMap.set(order[i], i);
  }
  const rank = (p: string): number => rankMap.get(p) ?? (order.length + 1);

  const eligible = (p: string): boolean =>
    !isTestFile(p) && !isGeneratedFile(p) && !(openPrPaths?.has(p) ?? false);

  const strict = jobs.ratchet ? surveyStrictErrors(tsm, repoDir, tsconfig, flags) : [];
  const allGraphPaths = Object.keys(graph);
  const eligibleGraphPaths = allGraphPaths.filter(eligible);
  const shortcuts = jobs.shortcut ? await surveyShortcuts(tsm, repoDir, eligibleGraphPaths, now) : [];
  const sonar = jobs.sonar && sonarConfig ? await surveySonarIssues(sonarConfig.client, sonarConfig.projectKey, sonarConfig.rules) : undefined;

  const shortcutMap = new Map<string, ShortcutRef[]>();
  for (const fsObj of shortcuts) {
    shortcutMap.set(fsObj.path, fsObj.shortcuts.map(s => ({ kind: s.kind, line: s.line, ageDays: s.ageDays })));
  }

  const ratchetItems: WorkItem[] = [];
  for (const fsSurvey of strict) {
    const flag = fsSurvey.flag;
    const allowed = new Set(strictFiles[flag] ?? []);
    const fileEntries = Object.entries(fsSurvey.files);

    const sortedFileEntries = [...fileEntries].sort((a, b) => {
      const pathA = a[0];
      const dataA = a[1];
      const pathB = b[0];
      const dataB = b[1];

      const gA = fixabilityGroup(dataA.codes);
      const gB = fixabilityGroup(dataB.codes);
      if (gA !== gB) return gA - gB;

      const rA = rank(pathA);
      const rB = rank(pathB);
      if (rA !== rB) return rA - rB;

      if (dataA.count !== dataB.count) return dataB.count - dataA.count;

      return pathA.localeCompare(pathB);
    });

    for (const [pathStr, fileErr] of sortedFileEntries) {
      if (!eligible(pathStr)) continue;
      if (allowed.has(pathStr)) continue;

      const shortcutsList = shortcutMap.get(pathStr) ?? [];
      ratchetItems.push({
        id: "ratchet:" + flag + ":" + pathStr,
        job: "ratchet",
        flag,
        path: pathStr,
        strictErrors: fileErr.codes,
        diagnostics: fileErr.messages,
        shortcuts: shortcutsList,
        sonarIssues: [],
      });
    }
  }

  const shortcutItems: WorkItem[] = [];
  for (const fsObj of shortcuts) {
    if (!eligible(fsObj.path)) continue;
    shortcutItems.push({
      id: "shortcut:" + fsObj.path,
      job: "shortcut",
      path: fsObj.path,
      strictErrors: {},
      shortcuts: shortcutMap.get(fsObj.path) ?? [],
      sonarIssues: [],
    });
  }

  const sonarItems: WorkItem[] = [];
  if (sonar) {
    const sonarPaths = Object.keys(sonar.files).sort(byCodeUnit);
    for (const pathStr of sonarPaths) {
      if (!eligible(pathStr)) continue;
      const issues = sonar.files[pathStr];
      const issueRefs: SonarIssueRef[] = issues.map(iss => {
        const ref: SonarIssueRef = {
          key: iss.key,
          rule: iss.rule,
          message: iss.message,
          severity: iss.severity ?? "",
          type: iss.type ?? "",
        };
        if (iss.line !== undefined) {
          ref.line = iss.line;
        }
        return ref;
      });

      sonarItems.push({
        id: "sonar:" + pathStr,
        job: "sonar",
        path: pathStr,
        strictErrors: {},
        shortcuts: shortcutMap.get(pathStr) ?? [],
        sonarIssues: issueRefs,
      });
    }
  }

  const items = [...ratchetItems, ...shortcutItems, ...sonarItems];

  return {
    items,
    strict,
    shortcuts,
    sonar,
    order,
  };
}


