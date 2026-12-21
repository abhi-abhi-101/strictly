import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { describe, it, beforeEach, afterEach, expect } from "vitest";
import { Ledger } from "../../src/ledger/ledger.js";
import { addWorktree, commitTree } from "../../src/git/worktree.js";
import { AUTH_TABLE } from "../../src/migrate/night-settings.js";
import { allowedEdits, itemFileName, fixTurn, MigratorContext } from "../../src/migrate/migrator.js";
import { verifyProvenance } from "../../src/migrate/provenance.js";
import { WorkItem } from "../../src/types.js";
import { run } from "../../src/util/exec.js";

describe("migrator and provenance", { timeout: 60000 }, () => {
  const FAKE = path.resolve("test/fake-tirion.ts");
  let root: string;
  let repo: string;
  let baseSha: string;
  let wt: string;
  let ledger: Ledger;
  let events: string[];
  let ctx: MigratorContext;
  let item: WorkItem;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "migrator-test-"));
    repo = path.join(root, "repo");
    fs.mkdirSync(repo, { recursive: true });

    await run("git", ["init", "-q"], { cwd: repo });
    await run("git", ["config", "user.name", "t"], { cwd: repo });
    await run("git", ["config", "user.email", "t@example.com"], { cwd: repo });

    fs.mkdirSync(path.join(repo, "lib"), { recursive: true });
    fs.writeFileSync(path.join(repo, "lib", "a.ts"), "export const a = 1;\n", "utf8");
    fs.writeFileSync(path.join(repo, "lib", "b.ts"), "export const b = 2;\n", "utf8");

    await run("git", ["add", "-A"], { cwd: repo });
    await run("git", ["commit", "-q", "-m", "init"], { cwd: repo });

    baseSha = (await run("git", ["rev-parse", "HEAD"], { cwd: repo })).stdout.trim();
    wt = await addWorktree(repo, "item1", baseSha);

    fs.writeFileSync(path.join(root, "night.toml"), "schema_version = 1\n", "utf8");
    fs.writeFileSync(path.join(root, "auth.toml"), AUTH_TABLE + '\nsource = "stored"\n', "utf8");

    ledger = Ledger.open(path.join(root, "state", "ledger.db"));
    events = [];

    ctx = {
      ledger,
      stateDir: path.join(root, "state"),
      settingsBase: path.join(root, "night.toml"),
      authFrom: path.join(root, "auth.toml"),
      model: "gemini-test",
      timeoutSec: 30,
      command: process.execPath,
      commandArgs: [FAKE],
      log: (e, d) => {
        events.push(e);
        if (d) {
          Object.keys(d);
        }
      },
    };

    item = {
      id: "ratchet:noImplicitAny:lib/a.ts",
      job: "ratchet",
      flag: "noImplicitAny",
      path: "lib/a.ts",
      strictErrors: { TS7006: 1 },
      shortcuts: [],
      sonarIssues: [],
    };
  });

  afterEach(() => {
    try {
      ledger.close();
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("lets a ratchet item edit strict-files.json and names state files safely", () => {
    expect(allowedEdits(item)).toEqual(["lib/a.ts", "strict-files.json"]);
    expect(allowedEdits({ ...item, job: "shortcut" })).toEqual(["lib/a.ts"]);
    expect(itemFileName("ratchet:noImplicitAny:lib/a.ts")).toBe("ratchet_noImplicitAny_lib_a.ts");
  });

  it("runs a first turn, records the session and denies every other file", async () => {
    const res = await fixTurn(ctx, {
      item,
      worktree: wt,
      baseSha,
      round: 0,
      brief: "FAKE ok\nEDIT lib/a.ts\n",
      maxRequests: 5,
    });

    expect(res.turn.kind).toBe("ok");
    expect(res.changed).toEqual(["lib/a.ts"]);
    expect(res.tree.length).toBe(40);
    expect(res.summary.summary).toBe("fake edit");

    const sessions = ledger.sessionsFor(item.id);
    expect(sessions.length).toBe(1);
    expect(sessions[0].round).toBe(0);
    expect(sessions[0].sessionId).toBe("sess_fake0001");
    expect(sessions[0].treeHash).toBe(res.tree);
    expect(sessions[0].requests).toBe(3);

    expect(events).toContain("tirion-start");
    expect(events).toContain("tirion-session");
    expect(events).toContain("tirion-end");

    const settingsFile = path.join(root, "state", "tirion", "ratchet_noImplicitAny_lib_a.ts.toml");
    const settingsContent = fs.readFileSync(settingsFile, "utf8");
    expect(settingsContent).toContain('"Edit(lib/b.ts)"');
    expect(settingsContent).toContain('"Edit(lib/a.ts)"');
  });

  it("starts a first turn from a clean base commit", async () => {
    fs.writeFileSync(path.join(wt, "lib", "a.ts"), "junk\n", "utf8");
    fs.writeFileSync(path.join(wt, "lib", "new.ts"), "x\n", "utf8");

    const res = await fixTurn(ctx, {
      item,
      worktree: wt,
      baseSha,
      round: 0,
      brief: "FAKE ask",
      maxRequests: 5,
    });

    expect(res.turn.kind).toBe("asked_permission");
    expect(res.changed).toEqual([]);
    expect(fs.readFileSync(path.join(wt, "lib", "a.ts"), "utf8")).toBe("export const a = 1;\n");
    expect(fs.existsSync(path.join(wt, "lib", "new.ts"))).toBe(false);
  });

  it("keeps the earlier edits and the session in a repair round", async () => {
    const res0 = await fixTurn(ctx, {
      item,
      worktree: wt,
      baseSha,
      round: 0,
      brief: "FAKE ok\nEDIT lib/a.ts\n",
      maxRequests: 5,
    });

    const res1 = await fixTurn(ctx, {
      item,
      worktree: wt,
      baseSha,
      round: 1,
      brief: "FAKE ok\nEDIT lib/a.ts\n",
      maxRequests: 5,
      resumeSessionId: res0.turn.sessionId,
    });

    const aContent = fs.readFileSync(path.join(wt, "lib", "a.ts"), "utf8");
    expect(aContent).toBe("export const a = 1;\n// fake edit\n// fake edit\n");
    expect(res1.turn.sessionId).toBe(res0.turn.sessionId);

    const sessions = ledger.sessionsFor(item.id);
    expect(sessions.length).toBe(2);
    expect(sessions[0].round).toBe(0);
    expect(sessions[1].round).toBe(1);
  });

  it("accepts only the tree that Tirion's last turn left", async () => {
    const res = await fixTurn(ctx, {
      item,
      worktree: wt,
      baseSha,
      round: 0,
      brief: "FAKE ok\nEDIT lib/a.ts\n",
      maxRequests: 5,
    });

    const commit = await commitTree(wt, res.tree, baseSha, "fix", {
      name: "t",
      email: "t@example.com",
    });

    const provOk = await verifyProvenance(ledger, repo, item.id, commit);
    expect(provOk.ok).toBe(true);
    expect(provOk.sessionId).toBe("sess_fake0001");

    const provBase = await verifyProvenance(ledger, repo, item.id, baseSha);
    expect(provBase.ok).toBe(false);
    expect(provBase.reason).toContain("differs");

    const provMissing = await verifyProvenance(ledger, repo, "nonexistent", commit);
    expect(provMissing.ok).toBe(false);
    expect(provMissing.reason.startsWith("no Tirion session recorded")).toBe(true);
  });
});
