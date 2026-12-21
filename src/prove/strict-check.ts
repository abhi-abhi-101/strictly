import path from "node:path";
import type ts from "typescript";
import type { TsModule } from "./load-ts.js";
import type { Job, StrictFlag } from "../types.js";
import type { StrictFiles } from "./scope.js";

export type FileCounts = Record<string, number>;
export type ProgramDiagnostics = { counts: FileCounts; messages: string[] };

export function createProjectProgram(tsm: TsModule, projectDir: string, tsconfig: string, override: ts.CompilerOptions): { root: string; program: ts.Program; configErrors: readonly ts.Diagnostic[] } {
  const root = path.resolve(projectDir);
  const configPath = path.resolve(root, tsconfig);

  const host: ts.ParseConfigFileHost = {
    ...tsm.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => {
      throw new Error("tsconfig: " + tsm.flattenDiagnosticMessageText(d.messageText, "\n"));
    },
  };

  const parsed = tsm.getParsedCommandLineOfConfigFile(configPath, override, host);
  if (!parsed) {
    throw new Error("cannot read " + configPath);
  }

  const program = tsm.createProgram({
    rootNames: parsed.fileNames,
    options: parsed.options,
    projectReferences: parsed.projectReferences,
  });

  return { root, program, configErrors: parsed.errors };
}

export function projectDiagnostics(tsm: TsModule, projectDir: string, tsconfig: string, override: ts.CompilerOptions): ProgramDiagnostics {
  const { root, program, configErrors } = createProjectProgram(tsm, projectDir, tsconfig, override);
  const counts: FileCounts = {};
  const messages: string[] = [];

  const diagnostics = [...configErrors, ...tsm.getPreEmitDiagnostics(program)];

  for (const d of diagnostics) {
    const text = tsm.flattenDiagnosticMessageText(d.messageText, "\n");
    if (d.file) {
      const rel = path.relative(root, d.file.fileName).split(path.sep).join("/");
      if (rel.startsWith("..") || d.file.isDeclarationFile) continue;

      counts[rel] = (counts[rel] ?? 0) + 1;
      if (typeof d.start === "number") {
        const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
        messages.push(`${rel}:${line + 1}:${character + 1} TS${d.code} ${text}`);
      } else {
        messages.push(`${rel} TS${d.code} ${text}`);
      }
    } else {
      counts["<global>"] = (counts["<global>"] ?? 0) + 1;
      messages.push(`<global> TS${d.code} ${text}`);
    }
  }

  return { counts, messages };
}

export type StrictCheckInput = {
  baseDir: string;
  headDir: string;
  tsconfig: string;
  job: Job;
  flag?: StrictFlag;
  target: string;
  flags: StrictFlag[];
  strictFilesHead: StrictFiles;
};

export type StrictCheckResult = {
  strictOk: boolean;
  buildOk: boolean;
  findings: string[];
  diagnostics: string[];
  flags: Record<string, { base: FileCounts; head: FileCounts }>;
  build: { base: FileCounts; head: FileCounts };
};

export function strictCheck(tsm: TsModule, input: StrictCheckInput): StrictCheckResult {
  const result: StrictCheckResult = {
    strictOk: true,
    buildOk: true,
    findings: [],
    diagnostics: [],
    flags: {},
    build: { base: {}, head: {} },
  };

  const messagesFor = (pd: ProgramDiagnostics, file: string) => pd.messages.filter((m) => m.startsWith(file + ":") || m.startsWith(file + " "));

  const baseBuild = projectDiagnostics(tsm, input.baseDir, input.tsconfig, {});
  const headBuild = projectDiagnostics(tsm, input.headDir, input.tsconfig, {});
  result.build = { base: baseBuild.counts, head: headBuild.counts };

  for (const file of Object.keys(headBuild.counts)) {
    const b = baseBuild.counts[file] ?? 0;
    const h = headBuild.counts[file];
    if (h > b) {
      result.buildOk = false;
      result.findings.push(`build: ${file} went from ${b} to ${h} errors`);
      result.diagnostics.push(...messagesFor(headBuild, file));
    }
  }

  const flags = new Set<StrictFlag>();
  for (const f of input.flags) if (f === "noImplicitAny" || f === "strictNullChecks") flags.add(f);
  for (const f of Object.keys(input.strictFilesHead)) if (f === "noImplicitAny" || f === "strictNullChecks") flags.add(f);
  if (input.flag) if (input.flag === "noImplicitAny" || input.flag === "strictNullChecks") flags.add(input.flag);

  const orderedFlags = [...input.flags.filter(f => flags.has(f)), ...[...flags].filter(f => !input.flags.includes(f))];

  for (const F of orderedFlags) {
    const head = projectDiagnostics(tsm, input.headDir, input.tsconfig, { [F]: true });
    const counted = input.job !== "ratchet" || F === input.flag;
    const base: FileCounts = counted ? projectDiagnostics(tsm, input.baseDir, input.tsconfig, { [F]: true }).counts : {};
    if (counted) {
      result.flags[F] = { base, head: head.counts };
    }

    for (const L of input.strictFilesHead[F] ?? []) {
      const n = head.counts[L] ?? 0;
      if (n > 0) {
        result.strictOk = false;
        result.findings.push(`${F}: ${L} has ${n} errors but is listed in strict-files.json`);
        result.diagnostics.push(...messagesFor(head, L));
      }
    }

    const n = head.counts[input.target] ?? 0;
    if (input.job === "ratchet" && F === input.flag && !(input.strictFilesHead[F] ?? []).includes(input.target)) {
      if (n > 0) {
        result.strictOk = false;
        result.findings.push(`${F}: ${input.target} still has ${n} errors`);
        result.diagnostics.push(...messagesFor(head, input.target));
      }
    } else if (input.job !== "ratchet") {
      const b = base[input.target] ?? 0;
      if (n > b) {
        result.strictOk = false;
        result.findings.push(`${F}: ${input.target} went from ${b} to ${n} errors`);
        result.diagnostics.push(...messagesFor(head, input.target));
      }
    }
  }

  result.diagnostics = [...new Set(result.diagnostics)].slice(0, 20);
  return result;
}
