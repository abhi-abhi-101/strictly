import { describe, it, expect } from "vitest";
import type { GuardCounts, WorkItem } from "../../src/types.js";
import {
  GATE_MARKER, capLines, claimLine, gateComment, parseClaim, prTitle, renderCard, suppressions, type CardFacts, type Claim
} from "../../src/gate/evidence-card.js";

const zero: GuardCounts = {
  anyKeyword: 0, tsIgnore: 0, tsExpectError: 0, tsNocheck: 0, eslintDisable: 0,
  nosonar: 0, doubleCast: 0, nonNull: 0, definiteAssignment: 0, definiteAssignmentDecorated: 0,
  plainCast: 0
};

const base = "a".repeat(40);
const item: WorkItem = {
  id: "ratchet:noImplicitAny:lib/a.ts", job: "ratchet", flag: "noImplicitAny",
  path: "lib/a.ts", strictErrors: { TS7053: 3 }, shortcuts: [], sonarIssues: []
};

function facts(extra: Partial<CardFacts> = {}): CardFacts {
  return {
    js: { changed: false, files: [], diff: "" },
    dts: { changed: false, files: [], diff: "" },
    guardBefore: { ...zero, anyKeyword: 2, plainCast: 1 },
    guardAfter: { ...zero, anyKeyword: 2, plainCast: 3 },
    guardVerdict: "clean",
    strict: [{ flag: "noImplicitAny", before: 3, after: 0 }],
    changedFiles: ["lib/a.ts", "strict-files.json"],
    reasons: [], ...extra
  };
}

describe("evidence card", () => {
  it("writes a claim line that reads back, and ignores anything else", () => {
    const claim: Claim = { item: item.id, tier: "A", base };
    const line = claimLine(claim);
    expect(parseClaim(line)).toEqual(claim);
    expect(parseClaim("no claim")).toBeUndefined();
    expect(parseClaim("<!-- strictly:claim item=x tier=C base=" + base + " -->")).toBeUndefined();
  });

  it("explains a tier A card with the item, the checks and the turns", () => {
    const card = renderCard({
      item,
      tier: "A",
      baseSha: base,
      facts: facts(),
      night: "2026-12-22",
      position: { index: 7, total: 40 },
      sessions: ["sess_1"],
      rounds: [{ purpose: "first", tier: "BLOCKED" }, { purpose: "repair", tier: "A" }],
      summary: "Typed the key reads."
    });

    expect(card.startsWith(claimLine({ item: item.id, tier: "A", base }) + "\n")).toBe(true);
    expect(card).toContain("Tier A: the compiled JavaScript and the type declarations are unchanged");
    expect(card).toContain("Item 7 of 40: ratchet noImplicitAny on lib/a.ts.");
    expect(card).toContain("What changed, in Tirion's words: Typed the key reads.");
    expect(card).toContain("| Compiled JavaScript | identical |");
    expect(card).toContain("| noImplicitAny errors in lib/a.ts | 3 before, 0 after |");
    expect(card).toContain("any 2 -> 2, casts 1 -> 3");
    expect(card).toContain("first turn tier BLOCKED, repair turn tier A");
    expect(card).toContain("--base " + base);
    expect(card).not.toContain("--tsconfig");
    expect(card).not.toContain("<details>");
    expect(card).not.toContain("Runtime change");

    const cardWithTs = renderCard({
      item,
      tier: "A",
      baseSha: base,
      facts: facts(),
      night: "2026-12-22",
      sessions: ["sess_1"],
      rounds: [],
      tsconfig: "tsconfig.build.json"
    });
    expect(cardWithTs).toContain("--head <this pull request's head> --tsconfig tsconfig.build.json");
  });

  it("asks for a review on a tier B card and shows the JavaScript diff", () => {
    const card = renderCard({
      item,
      tier: "B",
      baseSha: base,
      facts: facts({
        js: { changed: true, files: ["dist/a.js"], diff: "-old\n+new" },
        reasons: ["JavaScript output changed"]
      }),
      night: "2026-12-22",
      sessions: ["sess_1"],
      rounds: [{ purpose: "first", tier: "B" }],
      runtimeChange: "Added a guard."
    });

    expect(card).toContain("Tier B: a person should review this change. Reasons: JavaScript output changed.");
    expect(card).toContain("| Compiled JavaScript | changed in dist/a.js |");
    expect(card).toContain("<summary>JavaScript diff</summary>");
    expect(card).toContain("+new");
    expect(card).toContain("Runtime change, in Tirion's words: Added a guard.");
    expect(card).toContain("Item: ratchet noImplicitAny on lib/a.ts.");
  });

  it("cuts long diffs and says how many lines were left out", () => {
    expect(capLines("a\nb\nc\nd", 2)).toBe("a\nb\n(2 more lines)");
    expect(capLines("a\nb", 5)).toBe("a\nb");
  });

  it("titles the pull request after the job and the file", () => {
    expect(prTitle(item)).toBe("strictly(ratchet): lib/a.ts");
    const shortcutItem: WorkItem = { ...item, id: "shortcut:lib/a.ts", job: "shortcut" };
    const card = renderCard({
      item: shortcutItem,
      tier: "A",
      baseSha: base,
      facts: facts(),
      night: "2026-12-22",
      sessions: [],
      rounds: []
    });
    expect(card).toContain("Item: shortcut removal in lib/a.ts.");
    expect(card).toContain("Written by Tirion.");
  });

  it("sums up the checks, SonarQube and the decision in the gate comment", () => {
    const headSha = "b".repeat(40);
    const comment = gateComment({
      headSha,
      checks: [{ name: "build-test", conclusion: "success" }],
      sonar: { status: "ERROR", failed: ["new_coverage 61.0 < 80"] },
      decision: "needs a person",
      reasons: ["failed_receipt"]
    });

    expect(comment.startsWith(GATE_MARKER + "\n")).toBe(true);
    expect(comment).toContain("Gate for head bbbbbbb:");
    expect(comment).toContain("| build-test | success |");
    expect(comment).toContain("| SonarQube quality gate | failed: new_coverage 61.0 < 80 |");
    expect(comment).toContain("Decision: needs a person (failed_receipt).");

    const noSonar = gateComment({
      headSha,
      checks: [{ name: "build-test", conclusion: "success" }],
      sonar: undefined,
      decision: "passed",
      reasons: []
    });
    expect(noSonar).not.toContain("SonarQube quality gate");

    const passedSonar = gateComment({
      headSha,
      checks: [],
      sonar: { status: "OK", failed: [] },
      decision: "passed",
      reasons: []
    });
    expect(passedSonar).toContain("| SonarQube quality gate | passed |");
  });

  it("counts every kind of suppression", () => {
    expect(suppressions({ ...zero, tsIgnore: 1, nosonar: 2 })).toBe(3);
  });
});
