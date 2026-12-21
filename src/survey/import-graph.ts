import path from "node:path";
import type { TsModule } from "../prove/load-ts.js";
import { createProjectProgram } from "../prove/strict-check.js";
import { byCodeUnit } from "../util/text.js";

export type ImportGraph = Record<string, string[]>;

export function buildImportGraph(tsm: TsModule, repoDir: string, tsconfig: string): ImportGraph {
  const { root, program } = createProjectProgram(tsm, repoDir, tsconfig, {});
  const options = program.getCompilerOptions();
  const graph: ImportGraph = {};
  const sourceFiles = program.getSourceFiles();

  const fileMap = new Map<string, string>();
  for (const sf of sourceFiles) {
    if (sf.isDeclarationFile) continue;
    const rel = path.relative(root, sf.fileName).split(path.sep).join("/");
    if (rel.startsWith("..")) continue;
    fileMap.set(sf.fileName, rel);
  }

  for (const sf of sourceFiles) {
    if (sf.isDeclarationFile) continue;
    const rel = fileMap.get(sf.fileName);
    if (!rel) continue;

    const imports: string[] = [];

    for (const statement of sf.statements) {
      let moduleSpecifier: string | undefined;
      if (tsm.isImportDeclaration(statement) && tsm.isStringLiteral(statement.moduleSpecifier)) {
        moduleSpecifier = statement.moduleSpecifier.text;
      } else if (tsm.isExportDeclaration(statement) && statement.moduleSpecifier && tsm.isStringLiteral(statement.moduleSpecifier)) {
        moduleSpecifier = statement.moduleSpecifier.text;
      }

      if (moduleSpecifier) {
        const resolved = tsm.resolveModuleName(moduleSpecifier, sf.fileName, options, tsm.sys).resolvedModule;
        if (resolved && !resolved.isExternalLibraryImport) {
          const resPath = resolved.resolvedFileName;
          if (!resPath.endsWith(".d.ts")) {
            const targetRel = path.relative(root, resPath).split(path.sep).join("/");
            if (!targetRel.startsWith("..")) {
              imports.push(targetRel);
            }
          }
        }
      }
    }

    graph[rel] = [...new Set(imports)].sort(byCodeUnit);
  }

  return graph;
}

export function dependencyOrder(graph: ImportGraph): string[] {
  const keys = Object.keys(graph).sort(byCodeUnit);
  const placed = new Set<string>();
  const result: string[] = [];

  while (placed.size < keys.length) {
    let chosen: string | undefined;

    for (const k of keys) {
      if (placed.has(k)) continue;
      const deps = graph[k] ?? [];
      const allDepsPlaced = deps.every((d) => !keys.includes(d) || placed.has(d));
      if (allDepsPlaced) {
        chosen = k;
        break;
      }
    }

    if (!chosen) {
      // Cycle: take the alphabetically smallest unplaced key
      for (const k of keys) {
        if (!placed.has(k)) {
          chosen = k;
          break;
        }
      }
    }

    if (chosen) {
      placed.add(chosen);
      result.push(chosen);
    } else {
      break;
    }
  }

  return result;
}
