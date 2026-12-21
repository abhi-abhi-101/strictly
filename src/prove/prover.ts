import fs from "node:fs";
import path from "node:path";
import type { TsModule } from "./load-ts.js";
import type { GuardCounts, Job, ProofResult, StrictFlag } from "../types.js";
import { checkScope, parseStrictFiles, STRICT_FILES, type ScopeResult } from "./scope.js";
import { countGuards, emptyCounts, judgeGuard, type GuardVerdict } from "./guard.js";
import { strictCheck, type StrictCheckResult } from "./strict-check.js";
import { emitProof, type EmitProof } from "./emit-proof.js";
import { decideTier } from "./tier.js";

export type ProveItem = { job: Job; flag?: StrictFlag; path: string };
export type ProveOptions = {
  tsconfig: string;
  flags: StrictFlag[];
  maxPlainCastsForTierA: number;
  quick?: boolean;
  roundKind?: "normal" | "coverage-repair";
};
export type QuickProof = { kind: "quick"; ok: boolean; scope: ScopeResult; guard: GuardVerdict; strict: StrictCheckResult; findings: string[] };
export type FullProof = { kind: "full"; result: ProofResult; reasons: string[]; scope: ScopeResult; guard: GuardVerdict; strict: StrictCheckResult; emit: EmitProof };

export function guardDelta(base: GuardCounts, head: GuardCounts): GuardCounts {
  return {
    anyKeyword: Math.max(0, head.anyKeyword - base.anyKeyword),
    tsIgnore: Math.max(0, head.tsIgnore - base.tsIgnore),
    tsExpectError: Math.max(0, head.tsExpectError - base.tsExpectError),
    tsNocheck: Math.max(0, head.tsNocheck - base.tsNocheck),
    eslintDisable: Math.max(0, head.eslintDisable - base.eslintDisable),
    nosonar: Math.max(0, head.nosonar - base.nosonar),
    doubleCast: Math.max(0, head.doubleCast - base.doubleCast),
    nonNull: Math.max(0, head.nonNull - base.nonNull),
    definiteAssignment: Math.max(0, head.definiteAssignment - base.definiteAssignment),
    definiteAssignmentDecorated: Math.max(0, head.definiteAssignmentDecorated - base.definiteAssignmentDecorated),
    plainCast: Math.max(0, head.plainCast - base.plainCast),
  };
}

function readOrNull(dir: string, rel: string): string | null {
  const p = path.join(dir, rel);
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
}

export function prove(tsm: TsModule, item: ProveItem, baseDir: string, headDir: string, changed: string[], opts: ProveOptions): QuickProof | FullProof {
  let scope = checkScope({
    changed,
    target: item.path,
    job: item.job,
    flag: item.flag,
    roundKind: opts.roundKind,
    strictFilesBase: readOrNull(baseDir, STRICT_FILES),
    strictFilesHead: readOrNull(headDir, STRICT_FILES),
  });

  const baseText = readOrNull(baseDir, item.path);
  const headText = readOrNull(headDir, item.path);

  if (headText === null) {
    scope = { ...scope, ok: false, findings: [...scope.findings, "the target file was deleted"] };
  }

  const baseCounts = baseText === null ? emptyCounts() : countGuards(tsm, item.path, baseText);
  const headCounts = headText === null ? emptyCounts() : countGuards(tsm, item.path, headText);
  const guard = judgeGuard(baseCounts, headCounts, opts.maxPlainCastsForTierA);

  const strictFilesHead = parseStrictFiles(readOrNull(headDir, STRICT_FILES) ?? "{}") ?? {};
  const strict = strictCheck(tsm, {
    baseDir,
    headDir,
    tsconfig: opts.tsconfig,
    job: item.job,
    flag: item.flag,
    target: item.path,
    flags: opts.flags,
    strictFilesHead,
  });

  const findings = [...scope.findings, ...guard.reasons, ...strict.findings];

  if (opts.quick) {
    return {
      kind: "quick",
      ok: scope.ok && guard.verdict !== "BLOCKED" && strict.strictOk && strict.buildOk,
      scope,
      guard,
      strict,
      findings,
    };
  }

  let emit: EmitProof;
  if (!scope.ok || guard.verdict === "BLOCKED" || !strict.strictOk || !strict.buildOk) {
    emit = { ok: true, js: { result: "CHANGED", files: [], diff: "" }, dts: { result: "CHANGED", files: [], diff: "" }, notes: ["emit proof skipped because the item is blocked"] };
  } else {
    emit = emitProof(tsm, baseDir, headDir, opts.tsconfig);
  }

  const decision = decideTier({
    scopeOk: scope.ok,
    guard: guard.verdict,
    strictOk: strict.strictOk,
    buildOk: strict.buildOk,
    emitOk: emit.ok,
    js: emit.js.result,
    dts: emit.dts.result,
  });

  const result: ProofResult = {
    scopeOk: scope.ok,
    guard: guardDelta(baseCounts, headCounts),
    strictClean: strict.strictOk,
    buildOk: strict.buildOk,
    js: emit.js.result,
    dts: emit.dts.result,
    changedFiles: changed,
    tier: decision.tier,
    findings: [...findings, ...emit.notes],
  };

  return { kind: "full", result, reasons: decision.reasons, scope, guard, strict, emit };
}
