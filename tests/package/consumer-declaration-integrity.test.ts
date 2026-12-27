import { expect, it } from "vitest";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

// Each mutation starts the declaration compiler in a child process.
const COMPILER_TIMEOUT_MS = 15_000;
it.each([
  "missing shared declaration",
  "empty hooks declaration",
  "third-party error",
  "type-only alias chain",
])(
  "checks declaration integrity: %s",
  (mutation) => {
    mkdirSync(".api-temp", { recursive: true });
    const root = mkdtempSync(".api-temp/declaration-integrity-");
    try {
      writeFileSync(
        join(root, "package.json"),
        '{"name":"consumer-fixture","type":"module"}',
      );
      const seed = join(root, "seed");
      mkdirSync(join(seed, "dist/hooks"), { recursive: true });
      const exports = Object.fromEntries(
        [".", "./hooks"].map((entry) => {
          const prefix = entry === "." ? "./dist/index" : "./dist/hooks/index";
          return [
            entry,
            {
              import: { types: `${prefix}.d.ts`, default: `${prefix}.js` },
              require: { types: `${prefix}.d.cts`, default: `${prefix}.cjs` },
            },
          ];
        }),
      );
      writeFileSync(
        join(seed, "package.json"),
        JSON.stringify({
          name: "declaration-fixture",
          type: "module",
          exports,
        }),
      );
      for (const folder of ["dist", "dist/hooks"]) {
        writeFileSync(
          join(seed, folder, "index.js"),
          "export const value = 1;",
        );
        writeFileSync(join(seed, folder, "index.cjs"), "exports.value = 1;");
        writeFileSync(
          join(seed, folder, "index.d.ts"),
          "export declare const value: number;",
        );
        writeFileSync(
          join(seed, folder, "index.d.cts"),
          "export declare const value: number;",
        );
      }
      writeFileSync(
        join(seed, "dist/index.d.cts"),
        'export { value } from "./client-shared.cjs";',
      );
      writeFileSync(
        join(seed, "dist/client-shared.d.cts"),
        "export declare const value: number;",
      );
      const installed = join(root, "node_modules/declaration-fixture");
      cpSync(seed, installed, { recursive: true });
      const run = () =>
        spawnSync(
          process.execPath,
          [
            "scripts/consumer-types.mjs",
            resolve(root),
            resolve("node_modules/typescript/bin/tsc"),
            resolve(installed, "package.json"),
          ],
          { encoding: "utf8" },
        );
      if (mutation === "missing shared declaration")
        rmSync(join(installed, "dist/client-shared.d.cts"));
      else if (mutation === "empty hooks declaration")
        writeFileSync(join(installed, "dist/hooks/index.d.cts"), "export {};");
      else if (mutation === "type-only alias chain") {
        writeFileSync(
          join(installed, "dist/core.d.cts"),
          "export declare class K {}",
        );
        writeFileSync(
          join(installed, "dist/client-shared.d.cts"),
          'import type {K} from "./core.cjs"; export {K}; export declare const value: number;',
        );
        writeFileSync(
          join(installed, "dist/index.d.cts"),
          'export {K,value} from "./client-shared.cjs";',
        );
      } else {
        mkdirSync(join(root, "node_modules/broken-peer"));
        writeFileSync(
          join(root, "node_modules/broken-peer/package.json"),
          '{"type":"commonjs","types":"index.d.ts"}',
        );
        writeFileSync(
          join(root, "node_modules/broken-peer/index.d.ts"),
          "export interface Peer { field: MissingPeerType }",
        );
        writeFileSync(
          join(installed, "dist/client-shared.d.cts"),
          'export type { Peer } from "broken-peer"; export declare const value: number;',
        );
      }
      const broken = run();
      if (
        mutation === "third-party error" ||
        mutation === "type-only alias chain"
      ) {
        expect(broken.status, broken.stderr).toBe(0);
        expect(broken.stdout).toContain(
          "Third-party declaration diagnostics excluded",
        );
      } else {
        expect(broken.status).toBe(1);
        expect(broken.stderr).toContain(
          mutation === "missing shared declaration"
            ? "client-shared"
            : "Declaration/runtime value exports differ",
        );
      }
    } finally {
      rmSync(root, { recursive: true });
    }
  },
  COMPILER_TIMEOUT_MS,
);
