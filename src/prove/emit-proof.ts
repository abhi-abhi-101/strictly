import path from "node:path";
import type ts from "typescript";
import type { TsModule } from "./load-ts.js";
import type { EmitResult } from "../types.js";
import { byCodeUnit } from "../util/text.js";

export const MARKERS = ["#__PURE__", "@__PURE__", "webpackChunkName", "@vite-ignore"];

export type EmitOutput = { files: Map<string, string>; markers: Map<string, Record<string, number>>; skipped: boolean; diagnostics: string[] };
export type EmitCompare = { result: EmitResult; files: string[]; diff: string };
export type EmitProof = { ok: boolean; js: EmitCompare; dts: EmitCompare; notes: string[] };

export function countMarkers(text: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const m of MARKERS) {
    counts[m] = text.split(m).length - 1;
  }
  return counts;
}

export function outputKind(file: string): "js" | "dts" | "other" {
  if (file.endsWith(".d.ts") || file.endsWith(".d.mts") || file.endsWith(".d.cts")) return "dts";
  if (file.endsWith(".js") || file.endsWith(".mjs") || file.endsWith(".cjs") || file.endsWith(".jsx")) return "js";
  return "other";
}

export function normalizeOutput(tsm: TsModule, fileName: string, text: string): string {
  const kind = outputKind(fileName);
  if (kind === "other") return text;
  const dts = kind === "dts";
  const sf = tsm.createSourceFile(
    fileName,
    text,
    tsm.ScriptTarget.Latest,
    false,
    dts ? tsm.ScriptKind.TS : fileName.endsWith(".jsx") ? tsm.ScriptKind.JSX : tsm.ScriptKind.JS
  );
  return tsm.createPrinter({ removeComments: true, newLine: tsm.NewLineKind.LineFeed }).printFile(sf);
}

export function emitProject(tsm: TsModule, projectDir: string, tsconfig: string): EmitOutput {
  const root = path.resolve(projectDir);
  const configPath = path.resolve(root, tsconfig);

  const host: ts.ParseConfigFileHost = {
    ...tsm.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => {
      throw new Error("tsconfig: " + tsm.flattenDiagnosticMessageText(d.messageText, "\n"));
    },
  };

  const parsed = tsm.getParsedCommandLineOfConfigFile(configPath, {}, host);
  if (!parsed) throw new Error("cannot read " + configPath);

  const options: ts.CompilerOptions = {
    ...parsed.options,
    sourceMap: false,
    inlineSourceMap: false,
    inlineSources: false,
    declarationMap: false,
    noEmit: false,
  };

  const program = tsm.createProgram({
    rootNames: parsed.fileNames,
    options,
    projectReferences: parsed.projectReferences,
  });

  const files = new Map<string, string>();
  const markers = new Map<string, Record<string, number>>();

  const emitted = program.emit(undefined, (fileName, text) => {
    const rel = path.relative(root, fileName).split(path.sep).join("/");
    if (outputKind(rel) === "other") return;
    files.set(rel, normalizeOutput(tsm, rel, text));
    markers.set(rel, countMarkers(text));
  });

  return {
    files,
    markers,
    skipped: emitted.emitSkipped,
    diagnostics: emitted.diagnostics.map((d) => tsm.flattenDiagnosticMessageText(d.messageText, "\n")),
  };
}

export function simpleDiff(file: string, a: string, b: string): string[] {
  const al = a.split("\n");
  const bl = b.split("\n");
  let prefix = 0;
  while (prefix < al.length && prefix < bl.length && al[prefix] === bl[prefix]) prefix++;
  let suffix = 0;
  while (suffix < al.length - prefix && suffix < bl.length - prefix && al[al.length - 1 - suffix] === bl[bl.length - 1 - suffix]) suffix++;

  const diff = [`--- base/${file}`, `+++ head/${file}`, `@@ line ${prefix + 1} @@`];
  for (let i = prefix; i < al.length - suffix; i++) diff.push("-" + al[i]);
  for (let i = prefix; i < bl.length - suffix; i++) diff.push("+" + bl[i]);
  return diff;
}

export function compareEmits(base: EmitOutput, head: EmitOutput, kind: "js" | "dts"): EmitCompare {
  const names = Array.from(new Set([...base.files.keys(), ...head.files.keys()]))
    .filter((n) => outputKind(n) === kind)
    .sort(byCodeUnit);

  const lines: string[] = [];
  const changed: string[] = [];

  for (const name of names) {
    const bExists = base.files.has(name);
    const hExists = head.files.has(name);
    const bText = base.files.get(name) ?? "";
    const hText = head.files.get(name) ?? "";
    const bMarkers = base.markers.get(name) ?? {};
    const hMarkers = head.markers.get(name) ?? {};

    if (bText !== hText || JSON.stringify(bMarkers) !== JSON.stringify(hMarkers) || bExists !== hExists) {
      changed.push(name);
      if (bText !== hText) lines.push(...simpleDiff(name, bText, hText));
      if (JSON.stringify(bMarkers) !== JSON.stringify(hMarkers)) {
        lines.push(`markers ${name}: base ${JSON.stringify(bMarkers)}, head ${JSON.stringify(hMarkers)}`);
      }
    }
  }

  const output = lines.length > 200 ? [...lines.slice(0, 200), "... diff cut at 200 lines"] : lines;
  return { result: changed.length === 0 ? "IDENTICAL" : "CHANGED", files: changed, diff: output.join("\n") };
}

export function emitProof(tsm: TsModule, baseDir: string, headDir: string, tsconfig: string): EmitProof {
  const base = emitProject(tsm, baseDir, tsconfig);
  const head = emitProject(tsm, headDir, tsconfig);
  const notes: string[] = [];
  let ok = true;

  if (base.skipped) { ok = false; notes.push("emit skipped at base"); }
  if (head.skipped) { ok = false; notes.push("emit skipped at head"); }

  const js = compareEmits(base, head, "js");
  const dts = compareEmits(base, head, "dts");

  const jsFiles = new Set([...base.files.keys(), ...head.files.keys()].filter(k => outputKind(k) === "js"));
  if (jsFiles.size === 0) {
      return { ok, js: { result: "CHANGED", files: [], diff: "" }, dts, notes: [...notes, "no JavaScript output, so runtime identity is not covered"] };
  }

  return { ok, js, dts, notes };
}
