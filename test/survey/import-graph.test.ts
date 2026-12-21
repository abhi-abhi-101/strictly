import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import { buildImportGraph, dependencyOrder } from "../../src/survey/import-graph.js";

describe("importGraph and dependencyOrder", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "import-graph-test-"));
    await fs.mkdir(path.join(tmpDir, "src"), { recursive: true });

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

    await fs.writeFile(path.join(tmpDir, "tsconfig.json"), JSON.stringify(tsconfig, null, 2));
    await fs.writeFile(path.join(tmpDir, "src/c.ts"), "export const c = 1;\n");
    await fs.writeFile(path.join(tmpDir, "src/b.ts"), 'import { c } from "./c.js";\nexport const b = c + 1;\n');
    await fs.writeFile(path.join(tmpDir, "src/a.ts"), 'import { b } from "./b.js";\nexport { c } from "./c.js";\nexport const a = b;\n');
    await fs.writeFile(path.join(tmpDir, "src/x.ts"), 'import { y } from "./y.js";\nexport const x = y;\n');
    await fs.writeFile(path.join(tmpDir, "src/y.ts"), 'import { x } from "./x.js";\nexport const y = 1;\nexport const z = x;\n');
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("builds correct import graph from temp project", async () => {
    const tsm = loadTypeScript(process.cwd()).ts;
    const graph = buildImportGraph(tsm, tmpDir, "tsconfig.json");

    expect(graph["src/a.ts"]).toEqual(["src/b.ts", "src/c.ts"]);
    expect(graph["src/b.ts"]).toEqual(["src/c.ts"]);
    expect(graph["src/c.ts"]).toEqual([]);
    expect(graph["src/x.ts"]).toEqual(["src/y.ts"]);
    expect(graph["src/y.ts"]).toEqual(["src/x.ts"]);
  });

  it("computes topological sort with cycle handling and missing imports", async () => {
    const tsm = loadTypeScript(process.cwd()).ts;
    const graph = buildImportGraph(tsm, tmpDir, "tsconfig.json");
    const order = dependencyOrder(graph);

    expect(order).toEqual(["src/c.ts", "src/b.ts", "src/a.ts", "src/x.ts", "src/y.ts"]);

    const customGraph = { "p": ["q"], "q": [], "r": ["missing"] };
    const customOrder = dependencyOrder(customGraph);
    expect(customOrder).toEqual(["q", "p", "r"]);
  });
}, 60000);
