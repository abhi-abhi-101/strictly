import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import { survey, fixabilityGroup, isGeneratedFile } from "../../src/survey/surveyor.js";

describe("surveyor", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "surveyor-test-"));
    await fs.mkdir(path.join(dir, "src"), { recursive: true });

    const tsconfig = {
      compilerOptions: {
        target: "ES2022",
        module: "nodenext",
        moduleResolution: "nodenext",
        rootDir: "./src",
        outDir: "./dist",
        strict: false,
        types: [],
        skipLibCheck: true,
      },
      include: ["src/**/*"],
    };

    await fs.writeFile(path.join(dir, "tsconfig.json"), JSON.stringify(tsconfig, null, 2));
    await fs.writeFile(path.join(dir, "src/util.ts"), "export function id(v) { return v; }\n");
    await fs.writeFile(path.join(dir, "src/main.ts"), 'import { id } from "./util.js";\nconst table = {};\nexport function read(k: string) { return table[k]; }\nexport const x = id(1) as number;\n');
    await fs.writeFile(path.join(dir, "src/opt.ts"), "export function len(s?: string) { return s.length; }\n");
    await fs.writeFile(path.join(dir, "src/main.test.ts"), "export const t: any = 1;\n");

    // init git repo so blame works
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const execFileAsync = promisify(execFile);
    await execFileAsync("git", ["init", "-q"], { cwd: dir });
    await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: dir });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    await execFileAsync("git", ["add", "."], { cwd: dir });
    await execFileAsync("git", ["commit", "-m", "init", "-q"], { cwd: dir });
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("groups files by how easy their error codes are to fix", () => {
    expect(fixabilityGroup({ TS7006: 2 })).toBe(0);
    expect(fixabilityGroup({ TS7053: 3, TS7005: 1 })).toBe(1);
    expect(fixabilityGroup({ TS7053: 4 })).toBe(2);
    expect(fixabilityGroup({ TS2345: 1 })).toBe(2);
    expect(fixabilityGroup({})).toBe(0);
  });

  it("recognises generated files by folder or suffix", () => {
    expect(isGeneratedFile("src/generated/a.ts")).toBe(true);
    expect(isGeneratedFile("src/a.generated.ts")).toBe(true);
    expect(isGeneratedFile("src/a.ts")).toBe(false);
  });

  it("surveys standard project and produces expected items and order", async () => {
    const tsm = loadTypeScript(process.cwd()).ts;
    const base = {
      tsm,
      repoDir: dir,
      tsconfig: "tsconfig.json",
      flags: ["noImplicitAny", "strictNullChecks"] as const,
      strictFiles: {},
      jobs: { ratchet: true, shortcut: true, sonar: false },
      now: Date.now(),
    };

    const res = await survey(base);
    const ids = res.items.map(i => i.id);

    expect(ids).toEqual([
      "ratchet:noImplicitAny:src/util.ts",
      "ratchet:noImplicitAny:src/main.ts",
      "ratchet:strictNullChecks:src/opt.ts",
      "shortcut:src/main.ts",
    ]);

    const utilItem = res.items.find(i => i.id === "ratchet:noImplicitAny:src/util.ts");
    expect(utilItem?.strictErrors).toEqual({ TS7006: 1 });
    expect(utilItem?.diagnostics?.[0]?.startsWith("src/util.ts:1:")).toBe(true);

    const shortcutItem = res.items.find(i => i.id === "shortcut:src/main.ts");
    expect(shortcutItem?.shortcuts).toHaveLength(1);
    expect(shortcutItem?.shortcuts[0].kind).toBe("plainCast");
    expect(shortcutItem?.shortcuts[0].line).toBe(4);
  });

  it("respects strictFiles exclusion and openPrPaths exclusion", async () => {
    const tsm = loadTypeScript(process.cwd()).ts;
    const input = {
      tsm,
      repoDir: dir,
      tsconfig: "tsconfig.json",
      flags: ["noImplicitAny", "strictNullChecks"] as const,
      strictFiles: { noImplicitAny: ["src/util.ts"] },
      jobs: { ratchet: true, shortcut: true, sonar: false },
      openPrPaths: new Set(["src/opt.ts"]),
      now: Date.now(),
    };

    const res = await survey(input);
    const ids = res.items.map(i => i.id);

    expect(ids).toEqual([
      "ratchet:noImplicitAny:src/main.ts",
      "shortcut:src/main.ts",
    ]);
  });

  it("surveys sonar issues when requested with matching rules", async () => {
    const tsm = loadTypeScript(process.cwd()).ts;
    const mockClient = {
      searchIssues: async () => [
        {
          key: "k1",
          rule: "typescript:S4325",
          component: "p:src/main.ts",
          line: 4,
          message: "m",
          severity: "MINOR",
          type: "CODE_SMELL",
        },
      ],
    };

    const input = {
      tsm,
      repoDir: dir,
      tsconfig: "tsconfig.json",
      flags: [] as const,
      strictFiles: {},
      jobs: { ratchet: false, shortcut: false, sonar: true },
      sonar: {
        client: mockClient,
        projectKey: "p",
        rules: ["S4325"],
      },
      now: Date.now(),
    };

    const res = await survey(input);
    const ids = res.items.map(i => i.id);

    expect(ids).toEqual(["sonar:src/main.ts"]);
    const sonarItem = res.items[0];
    expect(sonarItem.sonarIssues).toEqual([
      {
        key: "k1",
        rule: "typescript:S4325",
        line: 4,
        message: "m",
        severity: "MINOR",
        type: "CODE_SMELL",
      },
    ]);
  });
}, 60000);
