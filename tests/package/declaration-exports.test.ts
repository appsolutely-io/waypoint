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

it("preserves erased cross-entry exports without hiding missing runtime values", () => {
  mkdirSync(".api-temp", { recursive: true });
  const root = mkdtempSync(".api-temp/declaration-exports-");
  const source = `${root}/src/facade.ts`;
  const run = () =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { preserveTypeOnlyExports } from ${JSON.stringify(pathToFileURL(resolve("scripts/declaration-exports.mjs")).href)}; preserveTypeOnlyExports({facade:"src/facade.ts"},process.argv[1]);`,
        resolve(root),
      ],
      { encoding: "utf8" },
    );
  try {
    mkdirSync(`${root}/src`);
    mkdirSync(`${root}/dist`);
    writeFileSync(
      `${root}/src/core.ts`,
      "export const live=1; export function hidden() {};",
    );
    writeFileSync(
      source,
      'export {live} from "./core"; export type {hidden} from "./core";',
    );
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
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    for (const extension of ["ts", "cts"])
      expect(
        readFileSync(`${root}/dist/facade.d.${extension}`, "utf8"),
      ).toContain("live, type hidden");
    writeFileSync(source, 'export {live,hidden} from "./core";');
    for (const extension of ["ts", "cts"])
      writeFileSync(
        `${root}/dist/facade.d.${extension}`,
        'export { live, hidden } from "./shared.js";',
      );
    const missing = run();
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("Source value export missing at runtime");
  } finally {
    rmSync(root, { recursive: true });
  }
});
