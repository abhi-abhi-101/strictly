import type { GroundTruthVerifier, AgentWorkflowCheckpoint, ToolDefinition, JsonValue } from "@future-agi/omega-core";
import { 
  createGroundTruthReceipt,
  createGroundTruthContract,
  decidePromotion,
  createPromotionLedger,
  SqliteOmegaDurableTaskJournalStore,
  runOmegaDurableTaskEpoch,
  replayOmegaDurableTaskEpoch,
  ToolRegistry,
  OmegaRuntime,
  defineWorkflow,
  inputStep,
  toolStep,
  outputStep,
  AgentWorkflowRunner
} from "@future-agi/omega-core";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const thisFile = fileURLToPath(import.meta.url);
const ITEM_STEPS = ["survey", "brief", "fix", "prove", "gate", "promote"] as const;

type Row = { check: string; expected: string; actual: string; pass: boolean };
const rows: Row[] = [];

function record(check: string, expected: string, actual: string, pass: boolean): void {
  rows.push({ check, expected, actual, pass });
}

function runChild(args: string[]): { child: ChildProcess; done: Promise<number | null> } {
  const child = spawn(process.execPath, [thisFile, ...args], { stdio: "inherit" });
  const done = new Promise<number | null>(resolve => {
    child.on("exit", code => resolve(code));
  });
  return { child, done };
}

async function waitForFile(file: string, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(file)) return true;
    await sleep(100);
  }
  return false;
}

function countLines(file: string, line: string): number {
  if (!fs.existsSync(file)) return 0;
  return fs.readFileSync(file, "utf8").split("\n").filter(l => l === line).length;
}

function writeJson(file: string, value: unknown): void {
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function printTable(): void {
  console.log("check | expected | actual | PASS/FAIL");
  for (const row of rows) {
    console.log(`${row.check} | ${row.expected} | ${row.actual} | ${row.pass ? "PASS" : "FAIL"}`);
  }
  const passed = rows.filter(r => r.pass).length;
  console.log(`Omega check: ${passed} of ${rows.length} checks passed`);
}

function itemTools(dir: string, variant: string): ToolDefinition[] {
  const effectsLog = path.join(dir, "effects.log");
  return ITEM_STEPS.map(step => ({
    name: "check_" + step,
    description: "Omega check step " + step,
    inputSchema: { type: "object", additionalProperties: true },
    annotations: (variant === "plain" && step === "fix") ? {} : { idempotent: true },
    execute: async (): Promise<JsonValue> => {
      fs.appendFileSync(effectsLog, step + " run\n");
      if (step === "fix") {
        fs.writeFileSync(path.join(dir, "fix-started"), "");
        await sleep(5000);
      }
      return { step, ok: true };
    }
  }));
}

async function itemSetup(dir: string, variant: string) {
  const tools = itemTools(dir, variant);
  const registry = new ToolRegistry({ validateInput: true });
  for (const t of tools) registry.register(t);
  const runtime = new OmegaRuntime({ tools: registry });
  const steps = [
    inputStep("input"),
    ...ITEM_STEPS.map((step, i) => toolStep(step, tools[i], { arguments: { item: "a1" } })),
    outputStep("output")
  ];
  const wf = defineWorkflow({ id: "check-item", name: "check item", steps });
  const journal = await SqliteOmegaDurableTaskJournalStore.open(path.join(dir, "journal.db"));
  const runner = new AgentWorkflowRunner({
    runtime,
    journal: { store: journal, runId: "check:item:a1" },
    onCheckpoint: (checkpoint: AgentWorkflowCheckpoint) => {
      const file = path.join(dir, "item.ckpt.json");
      fs.writeFileSync(file + ".tmp", JSON.stringify(checkpoint));
      fs.renameSync(file + ".tmp", file);
    }
  });
  return { runner, workflow: wf.workflow, journal };
}

async function itemResume(dir: string, variant: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  const run = runChild(["--item-run", dir, variant]);
  const started = await waitForFile(path.join(dir, "fix-started"), 60000);
  if (started) {
    run.child.kill("SIGKILL");
    await run.done;
    console.log("process stopped");
  }
  record(variant + ": child killed during fix", "killed", String(started), started);

  const ckpt = readJson(path.join(dir, "item.ckpt.json")) as AgentWorkflowCheckpoint;
  const completed = Array.isArray(ckpt.completedNodeIds) ? ckpt.completedNodeIds : [];
  const n = 1 + ITEM_STEPS.findIndex(step => !completed.includes(step));
  console.log("picked up again from step " + n + " of 6");
  record(variant + ": resume point", "step 3 of 6", "step " + n + " of 6", n === 3);

  await runChild(["--item-resume", dir, variant]).done;
  const res = readJson(path.join(dir, "item-resume-result.json")) as { status: string; steps: { nodeId: string; status: string; error: string | null }[] };
  
  if (variant === "idem") {
    record("idem: resumed run", "succeeded", res.status, res.status === "succeeded");
    for (const step of ITEM_STEPS) {
      const count = countLines(path.join(dir, "effects.log"), step + " run");
      const expected = (step === "fix") ? 2 : 1;
      record("idem: " + step + " runs", String(expected), String(count), count === expected);
    }
  } else {
    const fixStep = res.steps.find(s => s.nodeId === "fix");
    const fixCount = countLines(path.join(dir, "effects.log"), "fix run");
    const proveCount = countLines(path.join(dir, "effects.log"), "prove run");
    record("plain: fix not re-run", "refused, fix ran once", res.status + " " + (fixStep?.error ?? "") + " fixCount=" + fixCount, fixCount === 1);
    record("plain: prove did not run", "0", String(proveCount), proveCount === 0);
  }
}

function epochSteps(dir: string) {
  const effectsLog = path.join(dir, "epoch-effects.log");
  const steps = ["plan", "item:a", "item:b", "report"];
  return steps.map(stepId => ({
    stepId,
    stepKind: "activity" as const,
    handler: async () => {
      fs.appendFileSync(effectsLog, stepId + " run\n");
      if (stepId === "item:b") {
        fs.writeFileSync(path.join(dir, "item-b-started"), "");
        await sleep(5000);
      }
      return { result: { step: stepId } };
    }
  }));
}

async function nightRecovery(dir: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  const journalPath = path.join(dir, "epoch.db");
  const effectsLog = path.join(dir, "epoch-effects.log");

  const run = runChild(["--epoch-run", dir]);
  const started = await waitForFile(path.join(dir, "item-b-started"), 60000);
  if (started) {
    run.child.kill("SIGKILL");
    await run.done;
    console.log("process stopped");
  }
  record("epoch child killed during item:b", "killed", String(started), started);

  const journal = await SqliteOmegaDurableTaskJournalStore.open(journalPath);
  const replay = await replayOmegaDurableTaskEpoch({ taskId: "check:night", epochId: "check:night:e1", journal, expectedStepIds: ["plan", "item:a", "item:b", "report"] });
  journal.close();

  const itemB = replay.steps.find(s => s.stepId === "item:b");
  if (itemB) {
    const errorMsg = itemB.error ?? "";
    record("replay shows item:b interrupted", "failed (interrupted)", itemB.status + " " + errorMsg, itemB.status === "failed" && errorMsg.includes("interrupted"));
  }

  await runChild(["--epoch-resume", dir, "no"]).done;
  const resNo = readJson(path.join(dir, "epoch-resume-no-result.json")) as { steps?: { stepId: string; status: string; error?: string | null }[] };
  const itemBNo = resNo.steps?.find(s => s.stepId === "item:b");
  record("resume without takeover", "item:b refused", (itemBNo?.status ?? "none") + " " + (itemBNo?.error ?? ""), itemBNo?.status === "failed");
  console.log(`after resume without takeover: plan=${countLines(effectsLog, "plan run")} item:a=${countLines(effectsLog, "item:a run")} item:b=${countLines(effectsLog, "item:b run")}`);

  await runChild(["--epoch-resume", dir, "yes"]).done;
  const resYes = readJson(path.join(dir, "epoch-resume-yes-result.json")) as { status: string; steps?: { stepId: string; status: string; replayed: boolean }[] };
  record("resume with takeover", "succeeded", resYes.status, resYes.status === "succeeded");

  const planYes = resYes.steps?.find(s => s.stepId === "plan");
  const itemAYes = resYes.steps?.find(s => s.stepId === "item:a");
  record("plan replayed, not re-run", "replayed=true", "replayed=" + !!planYes?.replayed, !!planYes?.replayed);
  record("item:a replayed, not re-run", "replayed=true", "replayed=" + !!itemAYes?.replayed, !!itemAYes?.replayed);
  
  const bCount = countLines(effectsLog, "item:b run");
  const rCount = countLines(effectsLog, "report run");
  record("plan ran once", "1", String(countLines(effectsLog, "plan run")), countLines(effectsLog, "plan run") === 1);
  record("item:a ran once", "1", String(countLines(effectsLog, "item:a run")), countLines(effectsLog, "item:a run") === 1);
  record("item:b count >= 1", ">= 1", String(bCount), bCount >= 1);
  record("report ran once", "1", String(rCount), rCount === 1);
}

async function promotion(dir: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  const subject = { kind: "code", id: "item-a1", ref: "commit-a1" };
  const ledgerFile = path.join(dir, "ledger.jsonl");

  function makeReceipt(id: string, verifier: GroundTruthVerifier, status: "passed" | "failed") {
    return createGroundTruthReceipt({ 
      subject, 
      verifier, 
      checks: [{ id: id + "-check", status, assertions: ["Omega check " + id] }] 
    });
  }

  const ciProof = makeReceipt("ci-proof", { id: "strictly-proof", kind: "execution", trustTier: "strong", independent: true }, "passed");
  const sonarPass = makeReceipt("sonar-pass", { id: "sonarqube-cloud", kind: "static_analysis", trustTier: "medium", independent: true }, "passed");
  const sonarFail = makeReceipt("sonar-fail", { id: "sonarqube-cloud", kind: "static_analysis", trustTier: "medium", independent: true }, "failed");
  const llmReview = makeReceipt("llm-review", { id: "llm-reviewer", kind: "model_judge", trustTier: "weak", independent: false }, "passed");

  const contract = createGroundTruthContract({ subjectKind: "code", requiredTrustTier: "medium", allowedOracleKinds: ["execution", "static_analysis"] });

  const cases = [
    { name: "ci+sonar pass", receipts: [ciProof, sonarPass], expectedFn: (d: string) => d === "promote", expectedText: "promote" },
    { name: "ci pass, sonar fail", receipts: [ciProof, sonarFail], expectedFn: (d: string) => d === "reject", expectedText: "reject" },
    { name: "llm review only", receipts: [llmReview], expectedFn: (d: string) => d !== "promote", expectedText: "not promote" },
    { name: "no receipts", receipts: [], expectedFn: (d: string) => d === "needs_human", expectedText: "needs_human" }
  ];

  const ledger = createPromotionLedger(() => new Date().toISOString(), { filePath: ledgerFile });

  for (const c of cases) {
    const decision = decidePromotion({ subject, producer: { id: "tirion", kind: "agent" }, receipts: c.receipts, contract, policy: { minTrustTier: "medium" } });
    const policy = decision.metadata?.promotionPolicy;
    const reasons = (typeof policy === 'object' && policy !== null && 'reasonCodes' in policy && Array.isArray(policy.reasonCodes)) ? policy.reasonCodes.join(",") : "none";
    
    console.log(`Case: ${c.name}, Decision: ${decision.decision}, Reason: ${reasons}`);
    record(c.name, c.expectedText, decision.decision + " (" + reasons + ")", c.expectedFn(decision.decision));
    ledger.record(decision);
  }

  const before = ledger.verifyChain();
  record("ledger chain intact", "valid", "valid=" + before.valid, before.valid === true);

  const lines = fs.readFileSync(ledgerFile, "utf8").split("\n").filter(l => l.length > 0);
  const secondLine = JSON.parse(lines[1]);
  secondLine.decision.reason = "tampered";
  lines[1] = JSON.stringify(secondLine);
  fs.writeFileSync(ledgerFile, lines.join("\n") + "\n");
  
  const after = ledger.verifyChain();
  record("ledger tamper detected", "invalid", "valid=" + after.valid + " reason=" + after.reason + " seq=" + after.brokenAtSeq, after.valid === false);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omega-check-"));
    console.log(`Driver mode. Working in: ${tmp}`);
    try {
      await itemResume(path.join(tmp, "item-idem"), "idem");
    } catch (e) { record("item resume, idempotent fix", "runs", String(e), false); }
    try {
      await itemResume(path.join(tmp, "item-plain"), "plain");
    } catch (e) { record("item resume, plain fix", "runs", String(e), false); }
    try {
      await nightRecovery(path.join(tmp, "night"));
    } catch (e) { record("night recovery", "runs", String(e), false); }
    try {
      await promotion(path.join(tmp, "promotion"));
    } catch (e) { record("promotion", "runs", String(e), false); }
    printTable();
    process.exitCode = rows.every(r => r.pass) ? 0 : 1;
  } else {
    const mode = args[0];
    const dir = args[1];
    try {
      if (mode === "--epoch-run" || mode === "--epoch-resume") {
        const isResume = mode === "--epoch-resume";
        const takeover = isResume ? args[2] === "yes" : false;
        const journal = await SqliteOmegaDurableTaskJournalStore.open(path.join(dir, "epoch.db"));
        
        let receipt;
        if (isResume) {
          receipt = await runOmegaDurableTaskEpoch({ 
            taskId: "check:night", 
            epochId: "check:night:e1", 
            journal, 
            steps: epochSteps(dir), 
            takeOverStepIds: takeover ? ["item:b"] : undefined 
          });
        } else {
          receipt = await runOmegaDurableTaskEpoch({ taskId: "check:night", epochId: "check:night:e1", journal, steps: epochSteps(dir) });
        }
        
        const summary = { 
          status: receipt.status, 
          counts: receipt.counts, 
          steps: receipt.steps.map(s => ({ stepId: s.stepId, status: s.status, replayed: s.replayed, error: s.error ?? null })) 
        };
        writeJson(path.join(dir, isResume ? `epoch-resume-${args[2]}-result.json` : "epoch-run-result.json"), summary);
        journal.close();
      } else if (mode === "--item-run" || mode === "--item-resume") {
        const variant = args[2];
        const s = await itemSetup(dir, variant);
        let out;
        if (mode === "--item-run") {
          out = await s.runner.run(s.workflow, { input: { item: "a1" } });
          writeJson(path.join(dir, "item-run-result.json"), { status: out.status, steps: out.steps.map(x => ({ nodeId: x.nodeId, status: x.status, error: x.error ?? null })) });
        } else {
          const checkpoint = readJson(path.join(dir, "item.ckpt.json")) as AgentWorkflowCheckpoint;
          out = await s.runner.resume(s.workflow, { input: { item: "a1" } }, { checkpoint });
          writeJson(path.join(dir, "item-resume-result.json"), { status: out.status, steps: out.steps.map(x => ({ nodeId: x.nodeId, status: x.status, error: x.error ?? null })) });
        }
        s.journal.close();
      } else {
        throw new Error("unknown mode: " + mode);
      }
    } catch (e) {
      writeJson(path.join(dir, mode.replace("--", "") + "-result.json"), { error: String(e) });
      process.exit(1);
    }
    process.exit(0);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
