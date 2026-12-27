import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";

// Fixture setup and mutation checks start API Extractor in a child process.
const API_TIMEOUT_MS = 15_000;
let baselineRoot = "";
const api = (root: string, local = false) =>
  spawnSync(
    process.execPath,
    [
      resolve("scripts/api.mjs"),
      "--entry=index",
      ...(local ? ["--local"] : []),
    ],
    { cwd: root, encoding: "utf8" },
  );

async function bundle(root: string): Promise<void> {
  for (const file of ["index", "middle", "core"])
    cpSync(`${root}/src/${file}.ts`, `${root}/dist/${file}.d.ts`);
  const result = await build({
    entryPoints: [`${root}/src/index.ts`],
    outfile: `${root}/dist/index.js`,
    bundle: true,
    format: "esm",
    metafile: true,
    logLevel: "silent",
  });
  const output = Object.values(result.metafile!.outputs)[0]!;
  for (const [format, ext] of [
    ["esm", "js"],
    ["cjs", "cjs"],
  ])
    writeFileSync(
      `${root}/dist/metafile-${format}.json`,
      JSON.stringify({ outputs: { [`dist/index.${ext}`]: output } }),
    );
}

beforeAll(async () => {
  mkdirSync(".api-temp", { recursive: true });
  baselineRoot = mkdtempSync(".api-temp/api-runtime-baseline-");
  mkdirSync(`${baselineRoot}/src`);
  mkdirSync(`${baselineRoot}/dist`);
  writeFileSync(
    `${baselineRoot}/package.json`,
    JSON.stringify({
      name: "api-fixture",
      version: "1.0.0",
      type: "module",
      exports: {
        ".": {
          import: { types: "./dist/index.d.ts", default: "./dist/index.js" },
          require: { types: "./dist/index.d.cts", default: "./dist/index.cjs" },
        },
        "./schema.json": "./dist/schema.json",
      },
    }),
  );
  writeFileSync(
    `${baselineRoot}/tsconfig.json`,
    JSON.stringify({
      compilerOptions: {
        module: "ESNext",
        moduleResolution: "Bundler",
        types: [],
        skipLibCheck: true,
      },
      files: ["dist/index.d.ts"],
    }),
  );
  writeFileSync(`${baselineRoot}/src/core.ts`, "export class KeptValue {}");
  writeFileSync(
    `${baselineRoot}/src/middle.ts`,
    'export {KeptValue} from "./core";',
  );
  writeFileSync(`${baselineRoot}/src/index.ts`, 'export * from "./middle";');
  await bundle(baselineRoot);
  const baseline = api(baselineRoot, true);
  expect(baseline.status, baseline.stdout + baseline.stderr).toBe(0);
}, API_TIMEOUT_MS);

afterAll(() => {
  if (baselineRoot) rmSync(baselineRoot, { recursive: true });
});

it.each([
  "entry",
  "middle",
  "format",
  "addition",
  "entry-addition",
  "entry-removal",
])(
  "API checking rejects runtime export changes: %s",
  async (mutation) => {
    const root = mkdtempSync(".api-temp/api-runtime-");
    try {
      cpSync(baselineRoot, root, { recursive: true });
      if (mutation === "entry" || mutation === "middle") {
        writeFileSync(
          `${root}/src/${mutation === "entry" ? "index" : "middle"}.ts`,
          'export type {KeptValue} from "./core";',
        );
        await bundle(root);
      } else if (mutation === "addition") {
        writeFileSync(
          `${root}/src/index.ts`,
          'export {KeptValue} from "./middle"; export const addedValue = 1;',
        );
        await bundle(root);
      } else if (mutation === "format") {
        const file = `${root}/dist/metafile-cjs.json`,
          metadata = JSON.parse(readFileSync(file, "utf8"));
        metadata.outputs["dist/index.cjs"].exports = [];
        writeFileSync(file, JSON.stringify(metadata));
      } else {
        const file = `${root}/etc/runtime-exports.json`;
        const record = JSON.parse(readFileSync(file, "utf8"));
        if (mutation === "entry-addition") record["./stale"] = [];
        else delete record["."];
        writeFileSync(file, JSON.stringify(record));
      }
      const result = api(root);
      expect(result.status).toBe(1);
      expect(result.stdout + result.stderr).toContain(
        mutation === "format"
          ? "ESM/CommonJS runtime exports differ"
          : "Runtime export contract",
      );
      if (mutation === "entry" || mutation === "middle")
        expect(result.stdout + result.stderr).toContain("KeptValue");
      if (mutation === "addition")
        expect(result.stdout + result.stderr).toContain("addedValue");
      expect(result.stdout + result.stderr).toContain("npm run api:update");
    } finally {
      rmSync(root, { recursive: true });
    }
  },
  API_TIMEOUT_MS,
);
