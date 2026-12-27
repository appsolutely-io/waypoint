import { expect, it } from "vitest";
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

it.each([
  "entry",
  "middle",
  "format",
  "addition",
  "entry-addition",
  "entry-removal",
])("API checking rejects runtime export changes: %s", async (mutation) => {
  mkdirSync(".api-temp", { recursive: true });
  const root = mkdtempSync(".api-temp/api-runtime-");
  const api = (local = false) =>
    spawnSync(
      process.execPath,
      [
        resolve("scripts/api.mjs"),
        "--entry=index",
        ...(local ? ["--local"] : []),
      ],
      { cwd: root, encoding: "utf8" },
    );
  const manifest = {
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
  };
  const bundle = async (): Promise<void> => {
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
  };
  try {
    mkdirSync(`${root}/src`);
    mkdirSync(`${root}/dist`);
    writeFileSync(`${root}/package.json`, JSON.stringify(manifest));
    writeFileSync(
      `${root}/tsconfig.json`,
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
    writeFileSync(`${root}/src/core.ts`, "export class KeptValue {}");
    writeFileSync(`${root}/src/middle.ts`, 'export {KeptValue} from "./core";');
    writeFileSync(`${root}/src/index.ts`, 'export * from "./middle";');
    await bundle();
    const baseline = api(true);
    expect(baseline.status, baseline.stdout + baseline.stderr).toBe(0);
    if (mutation === "entry" || mutation === "middle") {
      writeFileSync(
        `${root}/src/${mutation === "entry" ? "index" : "middle"}.ts`,
        'export type {KeptValue} from "./core";',
      );
      await bundle();
    } else if (mutation === "addition") {
      writeFileSync(
        `${root}/src/index.ts`,
        'export {KeptValue} from "./middle"; export const addedValue = 1;',
      );
      await bundle();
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
    const result = api();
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
});
