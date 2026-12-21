import fs from "node:fs";
import path from "node:path";
import { nightFacts, type PromotionView } from "./facts.js";
import { renderReport, templateNarrative, type Narrative } from "./morning-report.js";
import { writeNarrative, type ReporterSetup } from "./reporter.js";
import { postReport, type ReportPoster } from "./publish.js";

export type MorningSetup = {
  night: string;
  stateDir: string;
  runDir: string;
  promotions: PromotionView;
  reporter?: ReporterSetup;
  poster?: ReportPoster;
  log?: (text: string) => void;
};

export type MorningResult = {
  file: string;
  url?: string;
  narrative: Narrative;
  requests: number;
  problem?: string;
};

export async function morningReport(
  setup: MorningSetup
): Promise<MorningResult> {
  const facts = nightFacts({
    stateDir: setup.stateDir,
    runDir: setup.runDir,
    night: setup.night,
    promotions: setup.promotions,
  });

  let narrative: Narrative;
  let requests = 0;
  let reporterProblem: string | undefined;

  if (setup.reporter) {
    const r = await writeNarrative(facts, setup.reporter);
    narrative = r.narrative;
    requests = r.requests;
    reporterProblem = r.problem;
    const sessionStr = r.sessions.length > 0 ? " (Tirion " + r.sessions.join(", ") + ")" : "";
    const note =
      narrative.source === "reporter"
        ? "the Reporter agent wrote the paragraph in " +
          r.attempts +
          (r.attempts === 1 ? " try" : " tries") +
          " and " +
          r.requests +
          " model requests" +
          sessionStr
        : "the report uses the template paragraph: " +
          (reporterProblem ?? "the Reporter agent gave no paragraph") +
          sessionStr;
    setup.log?.(note);
  } else {
    narrative = { text: templateNarrative(facts), source: "template" };
    setup.log?.("the report uses the template paragraph: the Reporter agent is off");
  }

  const body = renderReport(facts, narrative);
  fs.mkdirSync(setup.runDir, { recursive: true });
  const file = path.join(setup.runDir, "report.md");
  fs.writeFileSync(file, body, "utf8");
  fs.writeFileSync(
    path.join(setup.runDir, "facts.json"),
    JSON.stringify(facts, null, 2) + "\n",
    "utf8"
  );

  let url: string | undefined;
  let postProblem: string | undefined;

  if (setup.poster) {
    try {
      url = await postReport(setup.poster, setup.night, body);
    } catch (e: unknown) {
      postProblem =
        "the report could not be posted: " +
        (e instanceof Error ? e.message : String(e));
      setup.log?.(postProblem);
    }
  }

  let problem: string | undefined;
  if (reporterProblem && postProblem) {
    problem = reporterProblem + "; " + postProblem;
  } else {
    problem = reporterProblem ?? postProblem;
  }

  const result: MorningResult = { file, narrative, requests };
  if (url !== undefined) {
    result.url = url;
  }
  if (problem !== undefined) {
    result.problem = problem;
  }
  return result;
}
