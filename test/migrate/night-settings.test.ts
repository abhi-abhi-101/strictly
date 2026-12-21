import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AUTH_TABLE,
  extractTomlTable,
  denyEditsFor,
  permissionsText,
  nightSettingsText,
  expandHome,
  trackedFiles,
  writeNightSettings,
} from "../../src/migrate/night-settings.js";
import { git } from "../../src/git/worktree.js";

describe("night-settings", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "night-settings-test-"));
  });

  afterEach(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("extracts one TOML table, also with Windows line endings", () => {
    const text = "a = 1\n\n[provider_profiles.google.authentication.primary]\nsource = \"stored\"\nscope = \"user\"\nkey = \"k1\"\n\n[other]\nx = 2\n";
    const expected = "[provider_profiles.google.authentication.primary]\nsource = \"stored\"\nscope = \"user\"\nkey = \"k1\"";
    expect(extractTomlTable(text, AUTH_TABLE)).toEqual(expected);

    const crlfText = text.replace(/\n/g, "\r\n");
    expect(extractTomlTable(crlfText, AUTH_TABLE)).toEqual(expected);

    expect(extractTomlTable("a = 1\n", AUTH_TABLE)).toBeUndefined();
  });

  it("denies every tracked file except the allowed ones", () => {
    expect(denyEditsFor(["lib/b.ts", "lib/a.ts", "strict-files.json", "lib/b.ts"], ["lib/a.ts", "strict-files.json"])).toEqual(["lib/b.ts"]);
  });

  it("writes the allow, deny and sandbox tables", () => {
    const pt = permissionsText(["lib/a.ts", "strict-files.json"], ["lib/b.ts"]);
    expect(pt).toContain('allow = ["Edit(lib/a.ts)", "Edit(strict-files.json)"]');
    expect(pt).toContain('  "Edit(lib/b.ts)",');
    expect(pt).toContain('  "Read(~/.ssh/**)",');
    expect(pt).toContain("[permissions.shell_sandbox]");
    expect(pt).toContain('mode = "required"');
    
    const count = (pt.match(/\[permissions\]/g) || []).length;
    expect(count).toBe(1);
  });

  it("puts the permissions between the base settings and the key table", () => {
    const st = nightSettingsText({
      base: "schema_version = 1\n\n",
      auth: "[provider_profiles.google.authentication.primary]\nsource = \"stored\"",
      allowEdits: ["lib/a.ts"],
      denyEdits: [],
    });
    expect(st.startsWith("schema_version = 1\n\n[permissions]\n")).toBe(true);
    expect(st).toContain("hide_credentials_from_commands = true\n\n[provider_profiles");
    expect(st.endsWith("source = \"stored\"\n")).toBe(true);
  });

  it("expands a leading tilde to the home folder", () => {
    expect(expandHome("~/x/y.toml", "/home/u")).toBe(path.join("/home/u", "x/y.toml"));
    expect(expandHome("~", "/home/u")).toBe("/home/u");
    expect(expandHome("/etc/a", "/home/u")).toBe("/etc/a");
  });

  it("writes a private settings file named after the item", () => {
    const basePath = path.join(tmpDir, "base.toml");
    fs.writeFileSync(basePath, "schema_version = 1\n");

    const authPath = path.join(tmpDir, "auth.toml");
    const authContent = "[provider_profiles.google.authentication.primary]\nsource = \"stored\"\nscope = \"user\"\nkey = \"k1\"\n";
    fs.writeFileSync(authPath, authContent);

    const file = writeNightSettings({
      stateDir: tmpDir,
      itemId: "ratchet:noImplicitAny:lib/a.ts",
      basePath,
      authFrom: authPath,
      allowEdits: ["lib/a.ts"],
      denyEdits: ["lib/b.ts"],
    });

    expect(file).toBe(path.join(tmpDir, "tir", "..", "tirion", "ratchet_noImplicitAny_lib_a.ts.toml").replace(/(\/[^/]+\/\.\.)/, ""));
    expect(file.startsWith(path.join(tmpDir, "tirion"))).toBe(true);

    const stat = fs.statSync(file);
    expect(stat.mode & 0o777).toBe(0o600);

    const content = fs.readFileSync(file, "utf8");
    expect(content).toContain('"Edit(lib/b.ts)"');
    expect(content).toContain('key = "k1"');
  });

  it("refuses to write settings without the key table", () => {
    const basePath = path.join(tmpDir, "base.toml");
    fs.writeFileSync(basePath, "schema_version = 1\n");

    const nonExistentAuth = path.join(tmpDir, "non-existent.toml");
    expect(() =>
      writeNightSettings({
        stateDir: tmpDir,
        itemId: "item1",
        basePath,
        authFrom: nonExistentAuth,
        allowEdits: [],
        denyEdits: [],
      })
    ).toThrow(/Tirion key settings not found/);

    const badAuth = path.join(tmpDir, "bad-auth.toml");
    fs.writeFileSync(badAuth, "x = 1\n");
    expect(() =>
      writeNightSettings({
        stateDir: tmpDir,
        itemId: "item1",
        basePath,
        authFrom: badAuth,
        allowEdits: [],
        denyEdits: [],
      })
    ).toThrow(/Tirion key settings not found/);
  });

  it(
    "lists the tracked files of a repo",
    async () => {
      const repoDir = path.join(tmpDir, "repo");
      fs.mkdirSync(repoDir);
      await git(repoDir, ["init", "-q"]);
      await git(repoDir, ["config", "user.name", "Test"]);
      await git(repoDir, ["config", "user.email", "test@example.com"]);

      fs.writeFileSync(path.join(repoDir, "b.ts"), "content b");
      fs.mkdirSync(path.join(repoDir, "lib"));
      fs.writeFileSync(path.join(repoDir, "lib", "a.ts"), "content a");

      await git(repoDir, ["add", "."]);
      await git(repoDir, ["commit", "-m", "initial", "-q"]);

      const files = await trackedFiles(repoDir);
      expect(files).toEqual(["b.ts", "lib/a.ts"]);
    },
    30000
  );
});
