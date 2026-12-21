import { run, scrubbedEnv } from "../util/exec.js";
import { sha256Hex } from "../util/hash.js";
import path from "node:path";
import fs from "node:fs";

export class GitError extends Error {
  constructor(
    message: string,
    readonly args: readonly string[],
    readonly code: number | null,
    readonly stderr: string
  ) {
    super(message);
    this.name = "GitError";
  }
}

export async function git(
  cwd: string,
  args: string[],
  options: { env?: Record<string, string>; input?: string; timeoutMs?: number } = {}
): Promise<string> {
  const result = await run("git", args, {
    cwd,
    env: scrubbedEnv({ GIT_TERMINAL_PROMPT: "0", ...options.env }),
    input: options.input,
    timeoutMs: options.timeoutMs ?? 120000,
  });

  if (!result.ok) {
    const stderrTrimmed = result.stderr.length > 300 ? result.stderr.slice(0, 300) : result.stderr;
    throw new GitError(
      `git ${args[0]} failed (exit ${result.code}): ${stderrTrimmed}`,
      args,
      result.code,
      result.stderr
    );
  }
  return result.stdout.trim();
}

export function assertSha(value: string): void {
  if (!/^[a-f0-9]{40}$/.test(value) && !/^[a-f0-9]{64}$/.test(value)) {
    throw new Error("not a git object id: " + value);
  }
}

function slug(s: string): string {
  return s
    .replace(/[^A-Za-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function branchName(night: string, item: { job: string; flag?: string; path: string }): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(night)) {
    throw new Error("invalid night format");
  }
  const jobPart = item.flag ? slug(item.job + "-" + item.flag) : slug(item.job);
  const base = "strictly/" + night + "/" + jobPart + "/";
  const pathSlug = slug(item.path);

  if (base.length + pathSlug.length <= 100) {
    if (pathSlug === "") return base + sha256Hex(item.path).slice(0, 8);
    return base + pathSlug;
  }

  const hash = sha256Hex(item.path).slice(0, 8);
  const maxPathLen = Math.max(0, 100 - base.length - 1 - hash.length);
  let cutPath = pathSlug.slice(0, maxPathLen).replace(/-$/, "");
  if (cutPath === "") {
    cutPath = hash;
  } else {
    cutPath = cutPath + "-" + hash;
  }
  return base + cutPath;
}

export function worktreePath(repoDir: string, name: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name === "." || name === "..") {
    throw new Error("invalid worktree name");
  }
  return path.join(path.resolve(repoDir), ".strictly", "wt", name);
}

export async function ensureExcludes(repoDir: string): Promise<void> {
  const commonDir = await git(repoDir, ["rev-parse", "--git-common-dir"]);
  const gitDir = path.isAbsolute(commonDir) ? commonDir : path.join(repoDir, commonDir);
  const infoDir = path.join(gitDir, "info");
  const excludeFile = path.join(infoDir, "exclude");

  if (!fs.existsSync(infoDir)) {
    fs.mkdirSync(infoDir, { recursive: true });
  }

  let content = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, "utf-8") : "";
  if (content.length > 0 && !content.endsWith("\n")) {
    content += "\n";
  }

  const lines = content.split("\n");
  const targets = [".strictly/", ".tirion/"];
  let changed = false;

  for (const target of targets) {
    if (!lines.includes(target)) {
      content += target + "\n";
      changed = true;
    }
  }

  if (changed) {
    fs.writeFileSync(excludeFile, content);
  }
}

export async function ensureClone(repoDir: string, remoteUrl: string): Promise<void> {
  if (remoteUrl.startsWith("-")) throw new Error("invalid remote url");
  const gitPath = path.join(repoDir, ".git");

  if (fs.existsSync(gitPath)) {
    const actual = await git(repoDir, ["remote", "get-url", "origin"]);
    if (actual !== remoteUrl) {
      throw new Error(`${repoDir} is a clone of ${actual}, expected ${remoteUrl}`);
    }
    return;
  }

  const parent = path.dirname(repoDir);
  if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
  await git(parent, ["clone", "--", remoteUrl, path.resolve(repoDir)]);
}

export async function fetchBase(repoDir: string, baseBranch: string): Promise<string> {
  if (!/^[A-Za-z0-9._/-]+$/.test(baseBranch) || baseBranch.startsWith("-") || baseBranch.includes("..")) {
    throw new Error("invalid branch name");
  }
  await git(repoDir, ["fetch", "origin", "+refs/heads/" + baseBranch + ":refs/remotes/origin/" + baseBranch]);
  const sha = await git(repoDir, ["rev-parse", "--verify", "refs/remotes/origin/" + baseBranch + "^{commit}"]);
  assertSha(sha);
  return sha;
}

export async function assertWorktreeRoot(wtPath: string): Promise<void> {
  const gitFile = path.join(wtPath, ".git");
  if (!fs.existsSync(gitFile) || fs.lstatSync(gitFile).isDirectory()) {
    throw new Error(`${wtPath} is not a linked git worktree`);
  }
  const root = await git(wtPath, ["rev-parse", "--show-toplevel"]);
  if (fs.realpathSync(root) !== fs.realpathSync(wtPath)) {
    throw new Error(`${wtPath} is not a linked git worktree`);
  }
}

export async function resetWorktree(wtPath: string, sha: string): Promise<void> {
  assertSha(sha);
  await assertWorktreeRoot(wtPath);
  await git(wtPath, ["checkout", "--force", "--detach", sha]);
  await git(wtPath, ["clean", "-fd"]);
}

export async function addWorktree(repoDir: string, name: string, sha: string): Promise<string> {
  assertSha(sha);
  const wt = worktreePath(repoDir, name);
  await ensureExcludes(repoDir);
  if (fs.existsSync(wt)) {
    try {
      await assertWorktreeRoot(wt);
      await resetWorktree(wt, sha);
      return wt;
    } catch {
      fs.rmSync(wt, { recursive: true, force: true });
      await git(repoDir, ["worktree", "prune"]);
    }
  }
  await git(repoDir, ["worktree", "add", "--detach", wt, sha]);
  return wt;
}

export async function removeWorktree(repoDir: string, name: string): Promise<void> {
  const wt = worktreePath(repoDir, name);
  if (fs.existsSync(wt)) {
    await git(repoDir, ["worktree", "remove", "--force", wt]);
  }
  await git(repoDir, ["worktree", "prune"]);
}
