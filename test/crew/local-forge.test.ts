import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { localForge, readForge } from "../../src/crew/local-forge.js";

describe("local forge", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-forge-"));
    file = path.join(dir, "state", "local-forge.json");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function openPr(): Promise<number> {
    const forge = localForge(file);
    const pr = await forge.createPr({
      title: "strictly(ratchet): lib/a.ts",
      head: "strictly/n1/a",
      base: "main",
      body: "card one",
    });
    return pr.number;
  }

  it("keeps pull requests in a file that a new forge reads back", async () => {
    const forge1 = localForge(file);
    const pr = await forge1.createPr({
      title: "strictly(ratchet): lib/a.ts",
      head: "strictly/n1/a",
      base: "main",
      body: "card one",
    });
    expect(pr.number).toBe(1);
    expect(pr.html_url).toBe("local:pull/1");
    expect(pr.state).toBe("open");

    const forge2 = localForge(file);
    const found1 = await forge2.findPrByHead("strictly/n1/a");
    expect(found1?.number).toBe(1);

    const found2 = await forge2.findPrByHead("strictly/n1/b");
    expect(found2).toBeUndefined();

    const fetched = await forge2.getPr(1);
    expect(fetched.title).toBe("strictly(ratchet): lib/a.ts");
    expect(fetched.head.ref).toBe("strictly/n1/a");

    const state = readForge(file);
    expect(state.prs[0]?.body).toBe("card one");
  });

  it("updates the body, adds each label once and replaces a marked comment", async () => {
    await openPr();
    const forge = localForge(file);

    const updated = await forge.updateIssue(1, { title: "strictly(ratchet): lib/a.ts again", body: "card two" });
    expect(updated.number).toBe(1);
    expect(updated.title).toBe("strictly(ratchet): lib/a.ts again");
    const state1 = readForge(file);
    expect(state1.prs[0]?.body).toBe("card two");

    await forge.addLabels(1, ["strictly", "tier-a"]);
    await forge.addLabels(1, ["strictly", "tier-a"]);
    const state2 = readForge(file);
    expect(state2.prs[0]?.labels).toEqual(["strictly", "tier-a"]);

    const res1 = await forge.upsertComment(1, "<!-- strictly:gate -->", "first");
    expect(res1).toEqual({ id: 1, created: true });

    const res2 = await forge.upsertComment(1, "<!-- strictly:gate -->", "second");
    expect(res2).toEqual({ id: 1, created: false });

    const state3 = readForge(file);
    expect(state3.comments).toEqual([{ n: 1, marker: "<!-- strictly:gate -->", body: "second" }]);
  });

  it("reuses an open issue with the same title marker", async () => {
    const forge = localForge(file);

    const r1 = await forge.findOrCreateIssue(
      "lib/a.ts needs a person",
      "strictly(ratchet): lib/a.ts needs a person",
      "body"
    );
    expect(r1.created).toBe(true);
    expect(r1.issue.number).toBe(1);
    expect(r1.issue.html_url).toBe("local:issues/1");

    const r2 = await forge.findOrCreateIssue(
      "lib/a.ts needs a person",
      "strictly(ratchet): lib/a.ts needs a person",
      "body"
    );
    expect(r2.created).toBe(false);
    expect(r2.issue.number).toBe(1);

    const prNum = await openPr();
    expect(prNum).toBe(2);

    const r3 = await forge.findOrCreateIssue(
      "lib/b.ts needs a person",
      "strictly(ratchet): lib/b.ts needs a person",
      "body"
    );
    expect(r3.created).toBe(true);
    expect(r3.issue.number).toBe(3);

    await forge.updateIssue(1, { state: "closed" });

    const r4 = await forge.findOrCreateIssue(
      "lib/a.ts needs a person",
      "strictly(ratchet): lib/a.ts needs a person",
      "body"
    );
    expect(r4.created).toBe(true);
    expect(r4.issue.number).toBe(4);
  });

  it("never merges and reports no checks", async () => {
    const forge = localForge(file);
    const checks = await forge.listCheckRuns("a".repeat(40));
    expect(checks).toEqual([]);

    const merge = await forge.mergePr(1, { sha: "a".repeat(40), method: "squash" });
    expect(merge).toEqual({ ok: false, reason: "not-mergeable", message: "local mode never merges" });
  });

  it("refuses a forge file that is not valid", () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{\"prs\": 3}");
    expect(() => readForge(file)).toThrow("is not valid");

    fs.writeFileSync(file, "{\"prs\": [");
    expect(() => readForge(file)).toThrow("is not valid");
  });

  it("fails on numbers it does not have", async () => {
    const forge = localForge(file);
    await expect(forge.getPr(7)).rejects.toThrow("no local pull request 7");
    await expect(forge.addLabels(7, ["strictly"])).rejects.toThrow("no local pull request 7");
    await expect(forge.updateIssue(7, { body: "x" })).rejects.toThrow("no local pull request or issue 7");
  });
});
