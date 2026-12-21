import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Ledger } from "../../src/ledger/ledger.js";
import { promote, NEEDS_HUMAN_LABEL, type PromoteContext, type PromoteInput, issueBody } from "../../src/gate/promote.js";
import { GATE_MARKER } from "../../src/gate/evidence-card.js";
import { effectKey } from "../../src/gate/pull-request.js";
import type { WorkItem } from "../../src/types.js";
import type { MergeOutcome } from "../../src/github/client.js";

const night = "night-1";
const SHA = "a".repeat(40);
const item: WorkItem = { id: "ratchet:noImplicitAny:lib/a.ts", job: "ratchet", flag: "noImplicitAny", path: "lib/a.ts", strictErrors: { TS7006: 1 }, shortcuts: [], sonarIssues: [] };
const gate = { headSha: SHA, checks: [{ name: "strictly-proof", conclusion: "success" }], sonar: undefined };

type FakeGitHub = PromoteContext["github"] & { calls: string[]; comments: { n: number; marker: string; body: string }[] };

function fakeGitHub(options: { mergeOutcome?: MergeOutcome; merged?: boolean; issueExists?: boolean } = {}): FakeGitHub {
  const github: FakeGitHub = {
    calls: [],
    comments: [],
    async getPr(n) {
      github.calls.push("getPr " + n);
      return { number: n, state: "open", title: "t", html_url: "u", merged: options.merged ?? false, merged_at: options.merged === true ? "2026-01-01T00:00:00Z" : null, mergeable: true, head: { ref: "b", sha: SHA }, base: { ref: "main" } };
    },
    async mergePr(n, input) {
      github.calls.push("mergePr " + n + " " + input.sha + " " + input.title);
      return options.mergeOutcome ?? { ok: true, sha: "m".repeat(40) };
    },
    async addLabels(n, labels) {
      github.calls.push("addLabels " + n + " " + labels.join(","));
    },
    async upsertComment(n, marker, body) {
      github.comments.push({ n, marker, body });
      return { id: 1, created: true };
    },
    async findOrCreateIssue(titleMarker, title) {
      github.calls.push("findOrCreateIssue " + title);
      return { issue: { number: 77, title, html_url: "u", state: "open" }, created: options.issueExists !== true };
    },
  };
  return github;
}

function mergeInput(overrides: Partial<PromoteInput> = {}): PromoteInput {
  return { item, tier: "A", action: { action: "merge", reasons: ["promoted on independent receipts"] }, round: 0, pr: { number: 5, headSha: SHA }, gate, ...overrides };
}

describe("promote", () => {
  let dir: string;
  let ledger: Ledger;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-promote-"));
    ledger = Ledger.open(path.join(dir, "ledger.sqlite"));
    ledger.upsertItem({ night, id: item.id, job: "ratchet", flag: "noImplicitAny", path: "lib/a.ts" });
  });

  afterEach(() => {
    ledger.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function contextFor(github: FakeGitHub): PromoteContext {
    return { ledger, github, night };
  }

  it("merges a tier A fix, records it and posts the gate decision", async () => {
    const gh = fakeGitHub();
    const result = await promote(contextFor(gh), mergeInput());
    expect(result).toEqual({ status: "merged", prNumber: 5, mergeSha: "m".repeat(40) });
    expect(gh.calls).toContain("mergePr 5 " + SHA + " strictly(ratchet): lib/a.ts (#5)");
    const status = ledger.getItem(night, item.id);
    expect(status?.status).toBe("merged");
    expect(status?.tier).toBe("A");
    expect(status?.prNumber).toBe(5);
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0].marker).toBe(GATE_MARKER);
    expect(gh.comments[0].body).toContain("Decision: merged (promoted on independent receipts).");
  });

  it("merges only once when the same step runs again", async () => {
    const gh = fakeGitHub();
    const first = await promote(contextFor(gh), mergeInput());
    const second = await promote(contextFor(gh), mergeInput());
    expect(second).toEqual(first);
    const mergeCalls = gh.calls.filter(c => c.startsWith("mergePr"));
    expect(mergeCalls).toHaveLength(1);
  });

  it("hands the pull request to a person when GitHub refuses the merge", async () => {
    const gh = fakeGitHub({ mergeOutcome: { ok: false, reason: "head-moved", message: "Head branch was modified" } });
    const result = await promote(contextFor(gh), mergeInput());
    expect(result).toEqual({ status: "needs_human", prNumber: 5, reasons: ["the merge was refused: head-moved (Head branch was modified)"] });
    expect(gh.calls).toContain("addLabels 5 " + NEEDS_HUMAN_LABEL);
    expect(ledger.getItem(night, item.id)?.status).toBe("needs_human");
    expect(gh.comments[0].body).toContain("Decision: needs a person (the merge was refused: head-moved (Head branch was modified)).");
  });

  it("keeps a refused merge refused when the step runs again", async () => {
    const gh = fakeGitHub({ mergeOutcome: { ok: false, reason: "head-moved", message: "Head branch was modified" } });
    const first = await promote(contextFor(gh), mergeInput());
    const second = await promote(contextFor(gh), mergeInput());
    expect(second).toEqual(first);
    const mergeCalls = gh.calls.filter(c => c.startsWith("mergePr"));
    expect(mergeCalls).toHaveLength(1);
  });

  it("finishes a merge that an earlier run started without merging again", async () => {
    ledger.beginEffect(effectKey(night, item.id, "merge", 0), "merge");
    const gh = fakeGitHub({ merged: true });
    const result = await promote(contextFor(gh), mergeInput());
    expect(result).toEqual({ status: "merged", prNumber: 5, mergeSha: undefined });
    expect(gh.calls).toContain("getPr 5");
    const mergeCalls = gh.calls.filter(c => c.startsWith("mergePr"));
    expect(mergeCalls).toHaveLength(0);
    expect(ledger.getItem(night, item.id)?.status).toBe("merged");
    expect(gh.comments).toHaveLength(1);
  });

  it("merges a pull request that an earlier run started but GitHub never merged", async () => {
    ledger.beginEffect(effectKey(night, item.id, "merge", 0), "merge");
    const gh = fakeGitHub();
    const result = await promote(contextFor(gh), mergeInput());
    expect(result).toEqual({ status: "merged", prNumber: 5, mergeSha: "m".repeat(40) });
    expect(gh.calls).toContain("getPr 5");
    const mergeCalls = gh.calls.filter(c => c.startsWith("mergePr"));
    expect(mergeCalls).toHaveLength(1);
  });

  it("rejects a stored merge record it cannot read", async () => {
    const key = effectKey(night, item.id, "merge", 0);
    ledger.beginEffect(key, "merge");
    ledger.completeEffect(key, { merged: "yes" });
    await expect(promote(contextFor(fakeGitHub()), mergeInput())).rejects.toThrow("bad effect record");
  });

  it("labels the pull request and gives the reasons to a person", async () => {
    const gh = fakeGitHub();
    const result = await promote(contextFor(gh), mergeInput({ tier: "B", action: { action: "needs-human", reasons: ["tier B needs review"] }, pr: { number: 6, headSha: SHA } }));
    expect(result).toEqual({ status: "needs_human", prNumber: 6, reasons: ["tier B needs review"] });
    expect(gh.calls).toContain("addLabels 6 " + NEEDS_HUMAN_LABEL);
    expect(gh.comments[0].body).toContain("Decision: needs a person (tier B needs review).");
    const status = ledger.getItem(night, item.id);
    expect(status?.status).toBe("needs_human");
    expect(status?.tier).toBe("B");
    expect(status?.prNumber).toBe(6);
  });

  it("hands an item without a pull request to a person without calling GitHub", async () => {
    const gh = fakeGitHub();
    const result = await promote(contextFor(gh), mergeInput({ tier: "B", action: { action: "needs-human", reasons: ["tier B needs review"] }, pr: undefined }));
    expect(result).toEqual({ status: "needs_human", prNumber: undefined, reasons: ["tier B needs review"] });
    expect(gh.calls).toHaveLength(0);
    expect(gh.comments).toHaveLength(0);
    expect(ledger.getItem(night, item.id)?.status).toBe("needs_human");
  });

  it("opens one issue for a tier C item and reuses it when the step runs again", async () => {
    const gh = fakeGitHub();
    const input = mergeInput({ tier: "C", action: { action: "issue", reasons: ["tier C"] }, pr: undefined, findings: ["emit: lib/a.js changed"], sessions: ["sess_1"] });
    const result = await promote(contextFor(gh), input);
    expect(result).toEqual({ status: "issue", issueNumber: 77, created: true });
    expect(gh.calls).toContain("findOrCreateIssue strictly(ratchet, noImplicitAny): lib/a.ts needs a person");
    expect(gh.comments).toHaveLength(0);
    expect(ledger.getItem(night, item.id)?.status).toBe("issue");
    expect(ledger.getItem(night, item.id)?.tier).toBe("C");

    const result2 = await promote(contextFor(gh), input);
    expect(result2).toEqual({ status: "issue", issueNumber: 77, created: true });
    expect(gh.calls.filter(c => c.startsWith("findOrCreateIssue"))).toHaveLength(1);
  });

  it("adds this night's report to an issue that is already open", async () => {
    const gh = fakeGitHub({ issueExists: true });
    const result = await promote(contextFor(gh), mergeInput({ tier: "C", action: { action: "issue", reasons: ["tier C"] }, pr: undefined }));
    expect(result).toEqual({ status: "issue", issueNumber: 77, created: false });
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0].n).toBe(77);
    expect(gh.comments[0].marker).toBe("<!-- strictly:night night-1 -->");
  });

  it("writes the reasons, findings and sessions into the issue body", async () => {
    const body = issueBody(night, item, "C", ["tier C"], ["f1"], ["sess_1"]);
    expect(body).toContain("Why it stopped:");
    expect(body).toContain("- tier C");
    expect(body).toContain("What the proof found:");
    expect(body).toContain("- f1");
    expect(body).toContain("Tirion sessions: sess_1");

    const longBody = issueBody(night, item, "C", ["reason"], Array.from({ length: 25 }, (_, i) => "f" + i), ["sess_1"]);
    expect(longBody).toContain("- (5 more)");

    expect(issueBody(night, item, "C", [], ["f1"], ["sess_1"])).toContain("- no reason recorded");
    expect(issueBody(night, item, "C", ["reason"], [], ["sess_1"])).not.toContain("What the proof found:");
    expect(issueBody(night, item, "C", ["reason"], ["f1"], [])).toContain("Tirion sessions: none");
  });

  it("refuses to merge without a pull request", async () => {
    await expect(promote(contextFor(fakeGitHub()), mergeInput({ pr: undefined }))).rejects.toThrow("merge needs a pull request");
  });
});
