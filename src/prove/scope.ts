import type { Job, StrictFlag } from "../types.js";

export const STRICT_FILES = "strict-files.json";

export type StrictFiles = Record<string, string[]>;

export type ScopeInput = {
  changed: string[];
  target: string;
  job: Job;
  flag?: StrictFlag;
  roundKind?: "normal" | "coverage-repair";
  strictFilesBase: string | null;
  strictFilesHead: string | null;
};

export type ScopeResult = { ok: boolean; offending: string[]; findings: string[] };

export function isTestFile(p: string): boolean {
  return /(^|\/)(test|tests|__tests__|e2e)\//.test(p) || /\.(test|spec|e2e-spec)\.[cm]?[jt]sx?$/.test(p);
}

export function parseStrictFiles(text: string): StrictFiles | null {
  try {
    const obj = JSON.parse(text);
    if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
      return null;
    }
    const result: StrictFiles = {};
    for (const [key, value] of Object.entries(obj)) {
      if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
        return null;
      }
      result[key] = value;
    }
    return result;
  } catch {
    return null;
  }
}

export function checkScope(input: ScopeInput): ScopeResult {
  const { changed, target, job, flag, roundKind, strictFilesBase, strictFilesHead } = input;
  const offending: string[] = [];
  const findings: string[] = [];

  if (changed.length === 0) {
    return { ok: false, offending: [], findings: ["no files changed"] };
  }

  for (const p of changed) {
    const allowed =
      p === target || (p === STRICT_FILES && job === "ratchet") || (roundKind === "coverage-repair" && isTestFile(p));
    if (!allowed) {
      offending.push(p);
      findings.push(`${p} is outside the item's scope`);
    }
  }

  if (job === "ratchet") {
    if (!flag) {
      findings.push("ratchet item without a flag");
    } else if (!changed.includes(STRICT_FILES)) {
      findings.push(`strict-files.json: ${target} was not added to ${flag}`);
    } else {
      const base = strictFilesBase === null ? {} : parseStrictFiles(strictFilesBase);
      const head = strictFilesHead === null ? null : parseStrictFiles(strictFilesHead);

      if (base === null || head === null) {
        if (!offending.includes(STRICT_FILES)) offending.push(STRICT_FILES);
        findings.push("strict-files.json does not parse as an object of string lists");
      } else {
        const baseKeys = Object.keys(base);
        const headKeys = Object.keys(head);
        const allKeys = new Set([...baseKeys, ...headKeys]);

        let invalidFinding: string | null = null;
        for (const key of allKeys) {
          if (key === flag) continue;
          if (!baseKeys.includes(key) || !headKeys.includes(key)) {
            invalidFinding = "strict-files.json: lists were added or removed";
            break;
          }
          const baseList = base[key];
          const headList = head[key];
          if (baseList.length !== headList.length || !baseList.every((val, i) => val === headList[i])) {
            invalidFinding = `strict-files.json: the ${key} list changed`;
            break;
          }
        }

        if (invalidFinding) {
          if (!offending.includes(STRICT_FILES)) offending.push(STRICT_FILES);
          findings.push(invalidFinding);
        } else {
          // Check flag list transition
          const baseList = base[flag] ?? [];
          const headList = head[flag] ?? [];

          const baseSet = new Set(baseList);
          if (baseSet.has(target)) {
            if (!offending.includes(STRICT_FILES)) offending.push(STRICT_FILES);
            findings.push(`strict-files.json: the ${flag} list must gain exactly one entry, ${target}`);
          } else {
            const headListCopy = [...headList];
            let missing = false;
            for (const item of baseList) {
              const index = headListCopy.indexOf(item);
              if (index === -1) {
                missing = true;
                break;
              }
              headListCopy.splice(index, 1);
            }
            if (missing || headListCopy.length !== 1 || headListCopy[0] !== target) {
              if (!offending.includes(STRICT_FILES)) offending.push(STRICT_FILES);
              findings.push(`strict-files.json: the ${flag} list must gain exactly one entry, ${target}`);
            }
          }
        }
      }
    }
  }

  const ok = offending.length === 0 && findings.length === 0;
  return { ok, offending, findings };
}
