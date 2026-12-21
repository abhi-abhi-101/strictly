import { parseArgs } from "node:util";
import path from "node:path";
import fs from "node:fs";
import { git, addWorktree, removeWorktree, changedPaths, treeOf } from "../git/worktree.js";
import { parseStrictFiles, isTestFile, STRICT_FILES } from "../prove/scope.js";
import { prove, guardDelta } from "../prove/prover.js";
import { loadTypeScript, type TsModule } from "../prove/load-ts.js";
import type { Job, StrictFlag } from "../types.js";
import type { Io } from "./io.js";

export type ProveDeps = { loadTypeScript: (dir: string) => { ts: TsModule } };

const USAGE = "Usage: strictly prove --repo-dir <dir> --base <rev> --head <rev> [--target <path>] [--job ratchet|shortcut|sonar|types] [--flag noImplicitAny|strictNullChecks] [--tsconfig <file>] [--json <file>] [--quick]";

function isJob(v: string): v is Job {
  return v === "ratchet" || v === "shortcut" || v === "sonar" || v === "types";
}

function isFlag(v: string): v is StrictFlag {
  return v === "noImplicitAny" || v === "strictNullChecks";
}

const DEFAULT_DEPS: ProveDeps = { loadTypeScript };

export async function proveCommand(args: string[], io: Io, deps: ProveDeps = DEFAULT_DEPS): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        "repo-dir": { type: "string" },
        "base": { type: "string" },
        "head": { type: "string" },
        "target": { type: "string" },
        "job": { type: "string" },
        "flag": { type: "string" },
        "tsconfig": { type: "string" },
        "json": { type: "string" },
        "quick": { type: "boolean" },
      },
      strict: true,
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    io.stderr.write(message + "\n" + USAGE + "\n");
    return 2;
  }

  const { "repo-dir": repoDirRaw, base, head, target, job, flag, tsconfig, json, quick } = parsed.values;
  if (!repoDirRaw || !base || !head || base.startsWith("-") || head.startsWith("-") ||
      (job && !isJob(job)) || (flag && !isFlag(flag))) {
    io.stderr.write(USAGE + "\n");
    return 2;
  }

  const repoDir = path.resolve(repoDirRaw);

  let baseWt: string | undefined;
  let headWt: string | undefined;
  try {
    const baseSha = (await git(repoDir, ["rev-parse", "--verify", base + "^{commit}"])).trim();
    const headSha = (await git(repoDir, ["rev-parse", "--verify", head + "^{commit}"])).trim();

    baseWt = await addWorktree(repoDir, "prove-base", baseSha);
    headWt = await addWorktree(repoDir, "prove-head", headSha);

    const changed = await changedPaths(headWt, baseSha, await treeOf(repoDir, headSha));

    let inferTarget = target;
    if (!inferTarget) {
      const srcChanged = changed.filter((p) => p !== STRICT_FILES && !isTestFile(p));
      if (srcChanged.length !== 1) throw new Error("cannot infer the target: " + srcChanged.length + " changed source files; pass --target");
      inferTarget = srcChanged[0];
    }

    const inferJob: Job = (job && isJob(job)) ? job : (changed.includes(STRICT_FILES) ? "ratchet" : "shortcut");

    let inferFlag: StrictFlag | undefined = (flag && isFlag(flag)) ? flag : undefined;
    if (inferJob === "ratchet" && !inferFlag) {
      const baseStrict = parseStrictFiles(fs.existsSync(path.join(baseWt, STRICT_FILES)) ? fs.readFileSync(path.join(baseWt, STRICT_FILES), "utf8") : "{}") ?? {};
      const headStrict = parseStrictFiles(fs.existsSync(path.join(headWt, STRICT_FILES)) ? fs.readFileSync(path.join(headWt, STRICT_FILES), "utf8") : "{}") ?? {};

      for (const f of ["noImplicitAny", "strictNullChecks"] as const) {
        if (headStrict[f]?.includes(inferTarget) && !baseStrict[f]?.includes(inferTarget)) {
          inferFlag = f;
          break;
        }
      }
      if (!inferFlag) throw new Error("cannot infer the flag; pass --flag");
    }

    const { ts } = deps.loadTypeScript(repoDir);
    const proof = prove(ts, { job: inferJob, flag: inferFlag, path: inferTarget }, baseWt, headWt, changed, {
      tsconfig: tsconfig ?? "tsconfig.json",
      flags: ["noImplicitAny", "strictNullChecks"],
      maxPlainCastsForTierA: 3,
      quick: quick === true
    });

    const fresh = guardDelta(proof.guard.base, proof.guard.head);
    const suppressions = fresh.tsIgnore + fresh.tsExpectError + fresh.tsNocheck + fresh.eslintDisable + fresh.nosonar;
    const guardLine = "guard: " + proof.guard.verdict + " (new any " + fresh.anyKeyword + ", casts " + fresh.plainCast + ", double casts " + fresh.doubleCast + ", non-null " + fresh.nonNull + ", definite " + fresh.definiteAssignment + ", suppressions " + suppressions + ")";
    io.stdout.write(`item: ${inferJob}${inferFlag ? " " + inferFlag : ""} ${inferTarget}\n`);
    io.stdout.write(`changed: ${changed.join(", ")}\n`);
    io.stdout.write(`scope: ${proof.scope.ok ? "ok" : "violated: " + proof.scope.offending.join(", ")}\n`);
    io.stdout.write(guardLine + "\n");
    io.stdout.write(`strict: ${proof.strict.strictOk ? "ok" : proof.strict.findings.length + " findings"}\n`);
    io.stdout.write(`build: ${proof.strict.buildOk ? "ok" : "broken"}\n`);

    if (proof.kind === "full") {
      io.stdout.write(`js: ${proof.emit.js.result === "IDENTICAL" ? "IDENTICAL" : "CHANGED (" + proof.emit.js.files.join(", ") + ")"}\n`);
      io.stdout.write(`dts: ${proof.emit.dts.result === "IDENTICAL" ? "IDENTICAL" : "CHANGED (" + proof.emit.dts.files.join(", ") + ")"}\n`);
      io.stdout.write(`tier: ${proof.result.tier}\n`);
      io.stdout.write(`reasons: ${proof.reasons.length > 0 ? proof.reasons.join("; ") : "none"}\n`);
    } else {
      io.stdout.write(`quick: ${proof.ok ? "ok" : "blocked"}\n`);
    }

    const findings = proof.kind === "full" ? proof.result.findings : proof.findings;
    if (findings.length > 0) {
      io.stdout.write("findings:\n");
      for (const f of findings) io.stdout.write(`  ${f}\n`);
    }

    if (json) fs.writeFileSync(json, JSON.stringify(proof, null, 2) + "\n");

    if (proof.kind !== "full") return proof.ok ? 0 : 20;
    return proof.result.tier === "A" ? 0 : (proof.result.tier === "B" ? 10 : 20);

  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    io.stderr.write("strictly prove: " + message + "\n");
    return 1;
  } finally {
    if (baseWt) try { await removeWorktree(repoDir, "prove-base"); } catch (e: unknown) { io.stderr.write("strictly prove: cleanup of prove-base failed: " + (e instanceof Error ? e.message : String(e)) + "\n"); }
    if (headWt) try { await removeWorktree(repoDir, "prove-head"); } catch (e: unknown) { io.stderr.write("strictly prove: cleanup of prove-head failed: " + (e instanceof Error ? e.message : String(e)) + "\n"); }
  }
}

