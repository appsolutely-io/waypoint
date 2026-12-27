import { expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const cases: {
  name: string;
  files: Record<string, string>;
  expected: string[];
}[] = [
  {
    name: "direct type import",
    files: { "entry.ts": 'import type {K} from "./core"; export {K};' },
    expected: [],
  },
  {
    name: "middle module",
    files: {
      "entry.ts": 'export {K} from "./middle";',
      "middle.ts": 'import type {K} from "./core"; export {K};',
    },
    expected: [],
  },
  {
    name: "three-module chain",
    files: {
      "entry.ts": 'export {K} from "./bridge";',
      "bridge.ts": 'export {K} from "./middle";',
      "middle.ts": 'import type {K} from "./core"; export {K};',
    },
    expected: [],
  },
  {
    name: "cyclic re-exports",
    files: {
      "entry.ts": 'export {K} from "./middle";',
      "middle.ts": 'export {K} from "./core";',
      "core.ts": 'export {K} from "./entry";',
    },
    expected: [],
  },
  {
    name: "middle type-only star",
    files: {
      "entry.ts": 'export {K} from "./middle";',
      "middle.ts": 'export type * from "./core";',
    },
    expected: [],
  },
  {
    name: "class through two modules",
    files: {
      "entry.ts": 'export {K} from "./middle";',
      "middle.ts": 'export {K} from "./core";',
    },
    expected: ["K"],
  },
];
// Value classification starts the TypeScript compiler in a child process.
it.each(cases)(
  "classifies value exports through $name",
  ({ files, expected }) => {
    mkdirSync(".api-temp", { recursive: true });
    const root = mkdtempSync(".api-temp/value-exports-");
    try {
      for (const [name, source] of Object.entries({
        "core.ts": "export class K {}",
        ...files,
      }))
        writeFileSync(`${root}/${name}`, source);
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import ts from "typescript"; import {valueExportNames} from ${JSON.stringify(pathToFileURL(resolve("scripts/declaration-exports.mjs")).href)}; const file=process.argv[1]; const program=ts.createProgram([file],{module:ts.ModuleKind.ESNext,moduleResolution:ts.ModuleResolutionKind.Bundler,noLib:true,types:[]}); console.log(JSON.stringify(valueExportNames(program.getTypeChecker(),program.getSourceFile(file))));`,
          resolve(root, "entry.ts"),
        ],
        { encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(expected);
    } finally {
      rmSync(root, { recursive: true });
    }
  },
  15_000,
);
