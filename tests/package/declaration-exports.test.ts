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
    runtime: ["live"],
    declaration: 'export {live, hidden} from "./shared.js";',
    expected: 'export {live, type hidden} from "./shared.js";',
  },
  {
    runtime: ["live", "hidden"],
    declaration: 'export {live, hidden} from "./shared.js";',
    expected: 'export {live, hidden} from "./shared.js";',
  },
  {
    runtime: ["live"],
    declaration: 'export {live, type hidden} from "./shared.js";',
    expected: 'export {live, type hidden} from "./shared.js";',
  },
  {
    runtime: [],
    declaration: 'export type {hidden} from "./shared.js";',
    expected: 'export type {hidden} from "./shared.js";',
  },
])(
  "corrects declarations from runtime exports: $declaration",
  ({ runtime, declaration, expected }) => {
    mkdirSync(".api-temp", { recursive: true });
    const root = mkdtempSync(".api-temp/declaration-exports-");
    try {
      mkdirSync(`${root}/dist`);
      for (const [format, ext, types] of [
        ["esm", "js", "ts"],
        ["cjs", "cjs", "cts"],
      ]) {
        writeFileSync(
          `${root}/dist/metafile-${format}.json`,
          JSON.stringify({
            outputs: { [`dist/facade.${ext}`]: { exports: runtime } },
          }),
        );
        writeFileSync(`${root}/dist/facade.d.${types}`, declaration);
      }
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import {preserveTypeOnlyExports} from ${JSON.stringify(pathToFileURL(resolve("scripts/declaration-exports.mjs")).href)}; preserveTypeOnlyExports({facade:"source-not-required.ts"},process.argv[1]);`,
          resolve(root),
        ],
        { encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(0);
      for (const extension of ["ts", "cts"])
        expect(readFileSync(`${root}/dist/facade.d.${extension}`, "utf8")).toBe(
          expected,
        );
    } finally {
      rmSync(root, { recursive: true });
    }
  },
);
