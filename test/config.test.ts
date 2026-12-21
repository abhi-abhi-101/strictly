import { describe, it, expect, afterEach } from "vitest";
import { loadConfig, secretValues, requireNightLimits } from "../src/config.js";
import type { StrictlyConfig } from "../src/config.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("config", () => {
  let tmpDir: string;
  afterEach(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeConfig(name: string, config: unknown): string {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-config-"));
    const p = path.join(tmpDir, name);
    fs.writeFileSync(p, JSON.stringify(config));
    return p;
  }

  it("parses valid config", () => {
    const config = {
      target: { repoDir: ".", githubRepo: "abhi-abhi-101/strictly" },
      git: { authorEmail: "178576050+abhi-abhi-101@users.noreply.github.com" },
      sonar: { organization: "strictly-repo", projectKeyTarget: "strictly-target", projectKeyCrew: "strictly-crew" }
    };
    const p = writeConfig("test.json", config);
    const parsed = loadConfig({ path: p });

    expect(parsed.limits.nightHours).toBe(7);
    expect(parsed.limits.maxModelRequestsPerNight).toBe(0);
    expect(parsed.models.order).toEqual(["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
    expect(parsed.tirion.firstTurnRequests).toBe(15);
    expect(parsed.tirion.settingsBase).toBe("config/tirion-night.toml");
    expect(parsed.jobs.types.enabled).toBe(false);
    expect(parsed.jobs.sonar.rules.length).toBe(5);
    expect(parsed.ratchet.flags).toEqual(["noImplicitAny", "strictNullChecks"]);
    expect(parsed.tiers.maxPlainCastsForTierA).toBe(3);
    expect(parsed.gate.requiredChecks).toEqual(["build-test", "strictly-ratchet", "strictly-proof"]);
    expect(parsed.sonar.host).toBe("https://sonarcloud.io");
    expect(parsed.target.baseBranch).toBe("main");
  });

  it("validates ratchet flags", () => {
    const config = { target: { repoDir: "a", githubRepo: "o/r" }, git: { authorEmail: "a@b.c" }, sonar: { organization: "o", projectKeyTarget: "t", projectKeyCrew: "c" }, ratchet: { flags: ["strict"] } };
    const p = writeConfig("test.json", config);
    expect(() => loadConfig({ path: p })).toThrow(/ratchet.flags.0/);
  });

  it("validates repeating ratchet flags", () => {
    const config = { target: { repoDir: "a", githubRepo: "o/r" }, git: { authorEmail: "a@b.c" }, sonar: { organization: "o", projectKeyTarget: "t", projectKeyCrew: "c" }, ratchet: { flags: ["noImplicitAny", "noImplicitAny"] } };
    const p = writeConfig("test.json", config);
    expect(() => loadConfig({ path: p })).toThrow(/flags must not repeat/);
  });

  it("rejects an empty model order", () => {
    const config = { target: { repoDir: "a", githubRepo: "o/r" }, git: { authorEmail: "a@b.c" }, sonar: { organization: "o", projectKeyTarget: "t", projectKeyCrew: "c" }, models: { order: [] } };
    const p = writeConfig("test.json", config);
    expect(() => loadConfig({ path: p })).toThrow(/models\.order/);
  });

  it("validates author email", () => {
    const config = { target: { repoDir: "a", githubRepo: "o/r" }, git: {}, sonar: { organization: "o", projectKeyTarget: "t", projectKeyCrew: "c" } };
    const p = writeConfig("test.json", config);
    expect(() => loadConfig({ path: p })).toThrow(/git.authorEmail/);
  });

  it("validates github repo", () => {
    const config = { target: { repoDir: "a", githubRepo: "swagger" }, git: { authorEmail: "a@b.c" }, sonar: { organization: "o", projectKeyTarget: "t", projectKeyCrew: "c" } };
    const p = writeConfig("test.json", config);
    expect(() => loadConfig({ path: p })).toThrow(/target.githubRepo/);
  });

  it("names the file when the config is not valid JSON", () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-config-"));
    const p = path.join(tmpDir, "bad.json");
    fs.writeFileSync(p, "{ not json");
    expect(() => loadConfig({ path: p })).toThrow(/bad.json/);
  });

  it('parses strictly.config.json', () => {
    const config = loadConfig({ path: "strictly.config.json" });
    expect(config).toBeDefined();
  });

  it("lists only the secrets that are set", () => {
    expect(secretValues({ GITHUB_TOKEN: "x".repeat(12), SONAR_TOKEN: "", OTHER: "y" })).toEqual(["x".repeat(12)]);
  });

  it("refuses a real night without a model request cap", () => {
    const config = {
      target: { repoDir: "a", githubRepo: "o/r" },
      git: { authorEmail: "a@b.c" },
      sonar: { organization: "o", projectKeyTarget: "t", projectKeyCrew: "c" },
      limits: { maxModelRequestsPerNight: 0 }
    } as unknown as StrictlyConfig;
    expect(() => requireNightLimits(config)).toThrow();
    config.limits.maxModelRequestsPerNight = 400;
    expect(() => requireNightLimits(config)).not.toThrow();
  });
});
