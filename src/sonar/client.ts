import { z } from "zod";
import { createJsonRequester, parseJson } from "../util/http.js";
import type { FetchLike } from "../util/http.js";
import { trimTrailing } from "../util/text.js";

export type SonarClientOptions = {
  host: string;
  token: string;
  organization: string;
  fetch?: FetchLike;
  timeoutMs?: number;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
};

export type GateStatus = "OK" | "ERROR" | "NONE" | "UNKNOWN";

const ConditionSchema = z.object({
  status: z.string(),
  metricKey: z.string(),
  comparator: z.string().optional(),
  errorThreshold: z.string().optional(),
  actualValue: z.string().optional(),
});
export type GateCondition = z.infer<typeof ConditionSchema>;

const ProjectStatusSchema = z.object({
  projectStatus: z.object({
    status: z.string(),
    conditions: z.array(ConditionSchema).optional(),
  }),
});

const IssueSchema = z.object({
  key: z.string(),
  rule: z.string(),
  severity: z.string().optional(),
  component: z.string(),
  line: z.number().optional(),
  message: z.string(),
  type: z.string().optional(),
  status: z.string().optional(),
  resolution: z.string().optional(),
});
export type SonarIssue = z.infer<typeof IssueSchema>;

const IssuePageSchema = z.object({
  paging: z.object({
    pageIndex: z.number(),
    pageSize: z.number(),
    total: z.number(),
  }),
  issues: z.array(IssueSchema),
});

const PullRequestListSchema = z.object({
  pullRequests: z.array(
    z.object({
      key: z.string(),
      title: z.string().optional(),
      branch: z.string().optional(),
      status: z.object({ qualityGateStatus: z.string().optional() }).optional(),
    })
  ),
});
export type SonarPullRequest = z.infer<typeof PullRequestListSchema>["pullRequests"][number];

const RuleSchema = z.object({
  rule: z.object({
    key: z.string(),
    name: z.string(),
    mdDesc: z.string().optional(),
    htmlDesc: z.string().optional(),
    severity: z.string().optional(),
    type: z.string().optional(),
  }),
});
export type SonarRule = z.infer<typeof RuleSchema>["rule"];

export type IssueFilter = {
  componentKeys: string;
  pullRequest?: string;
  branch?: string;
  types?: string[];
  rules?: string[];
  statuses?: string[];
  resolutions?: string[];
  resolved?: boolean;
};

export function createSonarClient(options: SonarClientOptions) {
  const host = trimTrailing(options.host, "/");
  const request = createJsonRequester({
    service: "SonarQube",
    baseUrl: host,
    headers: {
      Authorization: "Bearer " + options.token,
      Accept: "application/json",
    },
    secrets: [options.token],
    fetch: options.fetch,
    timeoutMs: options.timeoutMs,
    attempts: options.attempts,
    sleep: options.sleep,
  });

  const parse = <T>(schema: z.ZodType<T>, data: unknown, what: string): T =>
    parseJson(schema, data, what, "SonarQube");

  function buildQuery(params: Record<string, unknown>): string {
    const queryParams = new URLSearchParams();
    queryParams.set("organization", options.organization);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        if (Array.isArray(value)) {
          if (value.length > 0) {
            queryParams.set(key, value.join(","));
          }
        } else if (typeof value === "string") {
          queryParams.set(key, value);
        } else if (typeof value === "number" || typeof value === "boolean") {
          queryParams.set(key, String(value));
        }
      }
    }
    return queryParams.toString();
  }

  const client = {
    async projectStatus(input: {
      projectKey: string;
      pullRequest?: string;
      branch?: string;
    }): Promise<{ status: GateStatus; conditions: GateCondition[] }> {
      try {
        const query = buildQuery({
          projectKey: input.projectKey,
          pullRequest: input.pullRequest,
          branch: input.branch,
        });
        const res = await request("GET", "/api/qualitygates/project_status?" + query);
        const data = parse(ProjectStatusSchema, res.data, "project status");
        const rawStatus = data.projectStatus.status;
        const status: GateStatus =
          rawStatus === "OK" || rawStatus === "ERROR" || rawStatus === "NONE"
            ? rawStatus
            : "UNKNOWN";
        return {
          status,
          conditions: data.projectStatus.conditions ?? [],
        };
      } catch {
        return { status: "UNKNOWN", conditions: [] };
      }
    },

    async searchIssues(filter: IssueFilter): Promise<SonarIssue[]> {
      const issues: SonarIssue[] = [];
      for (let page = 1; page <= 20; page++) {
        const query = buildQuery({
          componentKeys: filter.componentKeys,
          pullRequest: filter.pullRequest,
          branch: filter.branch,
          types: filter.types,
          rules: filter.rules,
          statuses: filter.statuses,
          resolutions: filter.resolutions,
          resolved: filter.resolved,
          ps: 500,
          p: page,
        });
        const res = await request("GET", "/api/issues/search?" + query);
        const pageData = parse(IssuePageSchema, res.data, "issue page");
        issues.push(...pageData.issues);
        if (
          issues.length >= pageData.paging.total ||
          pageData.issues.length === 0 ||
          pageData.issues.length < 500
        ) {
          break;
        }
      }
      return issues;
    },

    async pullRequests(projectKey: string): Promise<SonarPullRequest[]> {
      const query = buildQuery({
        project: projectKey,
      });
      const res = await request("GET", "/api/project_pull_requests/list?" + query);
      const data = parse(PullRequestListSchema, res.data, "pull request list");
      return data.pullRequests;
    },

    async rule(key: string): Promise<SonarRule> {
      const query = buildQuery({
        key,
      });
      const res = await request("GET", "/api/rules/show?" + query);
      const data = parse(RuleSchema, res.data, "rule");
      return data.rule;
    },

    async fixedIssues(projectKey: string): Promise<SonarIssue[]> {
      return await client.searchIssues({
        componentKeys: projectKey,
        statuses: ["CLOSED"],
        resolutions: ["FIXED"],
      });
    },
  };

  return client;
}

export type SonarClient = ReturnType<typeof createSonarClient>;
