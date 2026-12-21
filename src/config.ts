import { z } from "zod";
import fs from "node:fs";

export const ConfigSchema = z.object({
  target: z.object({
    repoDir: z.string().min(1),
    githubRepo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    baseBranch: z.string().default("main"),
    buildTsconfig: z.string().default("tsconfig.json"),
    testCommand: z.string().default("npm test"),
  }),
  jobs: z.object({
    shortcut: z.object({ enabled: z.boolean().default(true) }).prefault({}),
    ratchet: z.object({ enabled: z.boolean().default(true) }).prefault({}),
    sonar: z.object({
      enabled: z.boolean().default(true),
      rules: z.array(z.string()).default(["S4325", "S6571", "S4782", "S4204", "S2966"])
    }).prefault({}),
    types: z.object({ enabled: z.boolean().default(false) }).prefault({}),
  }).prefault({}),
  git: z.object({
    authorName: z.string().default("Strictly crew"),
    authorEmail: z.string().regex(/^[^@\s]+@[^@\s]+$/),
  }),
  ratchet: z.object({
    flags: z.array(z.enum(["noImplicitAny", "strictNullChecks"]))
      .min(1)
      .refine((items) => new Set(items).size === items.length, { message: "flags must not repeat" })
      .default(["noImplicitAny", "strictNullChecks"]),
  }).prefault({}),
  limits: z.object({
    nightHours: z.number().gt(0).default(7),
    untouchedHours: z.number().gt(0).default(6),
    maxItemsPerNight: z.number().int().nonnegative().default(16),
    maxAttemptsPerItem: z.number().int().nonnegative().default(2),
    maxRepairRounds: z.number().int().nonnegative().default(2),
    tirionTimeoutMin: z.number().int().nonnegative().default(15),
    itemTimeboxMin: z.number().int().nonnegative().default(45),
    gateTimeoutMin: z.number().int().nonnegative().default(25),
    maxMergesPerNight: z.number().int().nonnegative().default(20),
    maxModelRequestsPerNight: z.number().int().nonnegative().default(0),
    paceSecondsBetweenItems: z.number().int().nonnegative().default(0),
  }).prefault({}),
  models: z.object({
    order: z.array(z.string().min(1))
      .min(1)
      .default(["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]),
  }).prefault({}),
  tirion: z.object({
    command: z.string().min(1).default("tirion"),
    settingsBase: z.string().min(1).default("config/tirion-night.toml"),
    authFrom: z.string().min(1).default("~/.config/strictly/tirion-auth.toml"),
    firstTurnRequests: z.number().int().positive().default(15),
    repairTurnRequests: z.number().int().positive().default(10),
  }).prefault({}),
  sonar: z.object({
    host: z.string().default("https://sonarcloud.io"),
    organization: z.string().min(1),
    projectKeyTarget: z.string().min(1),
    projectKeyCrew: z.string().min(1),
  }),
  tiers: z.object({
    maxPlainCastsForTierA: z.number().int().nonnegative().default(3),
  }).prefault({}),
  gate: z.object({
    requiredChecks: z.array(z.string()).default(["build-test", "strictly-ratchet", "strictly-proof"]),
  }).prefault({}),
  report: z.object({
    agent: z.boolean().default(false),
    post: z.boolean().default(true),
    maxRequests: z.number().int().positive().default(4),
    timeoutMin: z.number().int().positive().default(5),
  }).prefault({}),
});

export type StrictlyConfig = z.infer<typeof ConfigSchema>;

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super("Invalid strictly config:\n" + issues.join("\n"));
  }
}

export function parseConfig(raw: unknown): StrictlyConfig {
  const result = ConfigSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => {
      const path = i.path.map(String).join(".");
      return `${path}: ${i.message}`;
    });
    throw new ConfigError(issues);
  }
  return result.data;
}

export function loadConfig(options: { path?: string; envFile?: string } = {}): StrictlyConfig {
  if (options.envFile && fs.existsSync(options.envFile)) {
    process.loadEnvFile(options.envFile);
  }
  const configPath = options.path ?? "strictly.config.json";
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, "utf-8"));
  } catch {
    throw new ConfigError([`${configPath}: file read or parse error`]);
  }
  return parseConfig(raw);
}

export function secretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  const keys = ["GITHUB_TOKEN", "SONAR_TOKEN", "GEMINI_API_KEY"];
  return keys.map((k) => env[k] ?? "").filter((v) => v.length > 0);
}

export function requireNightLimits(config: StrictlyConfig): void {
  if (config.limits.maxModelRequestsPerNight <= 0) {
    throw new Error("limits.maxModelRequestsPerNight must be set above 0 for a real night");
  }
}
