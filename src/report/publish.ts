import type { GitHubClient } from "../github/client.js";
import type { Ledger } from "../ledger/ledger.js";

export const REPORT_TITLE = "Strictly morning report";

export type ReportPoster = {
  github: Pick<GitHubClient, "findOrCreateIssue" | "updateIssue">;
  ledger: Pick<Ledger, "beginEffect" | "completeEffect">;
};

export async function postReport(
  poster: ReportPoster,
  night: string,
  body: string
): Promise<string> {
  const title = REPORT_TITLE + " " + night;
  const key = "report-issue:" + night;
  poster.ledger.beginEffect(key, "report-issue");
  const { issue, created } = await poster.github.findOrCreateIssue(
    title,
    title,
    body
  );
  if (!created) {
    await poster.github.updateIssue(issue.number, { body });
  }
  poster.ledger.completeEffect(key, {
    number: issue.number,
    url: issue.html_url,
  });
  return issue.html_url;
}
