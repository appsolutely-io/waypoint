import { build } from "tsup";
import { copyFile, mkdir, access } from "node:fs/promises";
import { removeBareChunkImports } from "./bare-chunk-imports.cjs";
import { preserveTypeOnlyExports } from "./declaration-exports.mjs";
import buildEntries from "./build-entries.json" with { type: "json" };
import { checkCommonJS } from "./commonjs-syntax.mjs";
const entry = { ...buildEntries };
for (const part of [
  "browser",
  "react",
  "hooks",
  "skin-default",
  "skin-antd",
  "testing",
]) {
  try {
    await access(`src/${part}/index.ts`);
    entry[`${part}/index`] = `src/${part}/index.ts`;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
await build({
  entry,
  format: ["esm", "cjs"],
  dts: true,
  splitting: true,
  platform: "browser",
  clean: true,
  // What each output holds and imports, for the size budgets; not packed.
  metafile: true,
  minify: true,
  // Development-only checks are the consumer's bundler's to decide. esbuild
  // fixes `process.env.NODE_ENV` at "production" for a minified browser
  // build; defining it as itself keeps it as written.
  esbuildOptions(options) {
    options.define = {
      ...options.define,
      "process.env.NODE_ENV": "process.env.NODE_ENV",
    };
  },
  external: ["react", "react-dom", "antd", "@testing-library/react", "vitest"],
  outDir: "dist",
  target: "es2022",
});
preserveTypeOnlyExports(entry);
removeBareChunkImports();
checkCommonJS("dist");
await build({
  entry: { cli: "src/cli.ts" },
  format: ["esm"],
  platform: "node",
  outDir: "dist",
  target: "es2022",
  minify: true,
});
await copyFile("src/protocol/schema.json", "dist/schema.json");
try {
  await copyFile("src/react/styles.css", "dist/styles.css");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
await mkdir("etc", { recursive: true });
