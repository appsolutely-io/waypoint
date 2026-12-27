import { expect, it } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

it.each([
  {
    source: 'export {live} from "./core"; export type {hidden} from "./core";',
    erased: true,
  },
  { source: 'export {live,hidden} from "./core";', erased: false },
  {
    source: 'export {live,hidden} from "./core"; export type * from "./core";',
    erased: false,
  },
  {
    source: 'export type * from "./core"; export {live,hidden} from "./core";',
    erased: false,
  },
  {
    source:
      'export const hidden = 1; export {live} from "./core"; export type * from "./core";',
    erased: false,
  },
])("preserves source value intent: $source", ({ source, erased }) => {
  mkdirSync(".api-temp", { recursive: true });
  const root = mkdtempSync(".api-temp/declaration-exports-");
  try {
    mkdirSync(`${root}/src`);
    mkdirSync(`${root}/dist`);
    writeFileSync(
      `${root}/src/core.ts`,
      "export const live=1; export function hidden() {};",
    );
    writeFileSync(`${root}/src/facade.ts`, source);
    for (const [format, extension, declaration] of [
      ["esm", "js", "ts"],
      ["cjs", "cjs", "cts"],
    ]) {
      writeFileSync(
        `${root}/dist/metafile-${format}.json`,
        JSON.stringify({
          outputs: { [`dist/facade.${extension}`]: { exports: ["live"] } },
        }),
      );
      writeFileSync(
        `${root}/dist/facade.d.${declaration}`,
        'export { live, hidden } from "./shared.js";',
      );
    }
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { preserveTypeOnlyExports } from ${JSON.stringify(pathToFileURL(resolve("scripts/declaration-exports.mjs")).href)}; preserveTypeOnlyExports({facade:"src/facade.ts"},process.argv[1]);`,
        resolve(root),
      ],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(erased ? 0 : 1);
    if (erased) {
      for (const extension of ["ts", "cts"])
        expect(
          readFileSync(`${root}/dist/facade.d.${extension}`, "utf8"),
        ).toContain("live, type hidden");
    } else {
      expect(result.stderr).toContain("Source value export missing at runtime");
    }
  } finally {
    rmSync(root, { recursive: true });
  }
});
