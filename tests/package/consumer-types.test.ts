import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import manifest from "../../package.json";

// Each manifest check starts the declaration compiler in a child process.
const COMPILER_TIMEOUT_MS = 30_000;
it.each([
  {
    name: "every code export compiles in CommonJS node16 and ESM consumers",
    wrong: false,
    typeDeclaration: "",
  },
  {
    name: "rejects an ESM declaration selected for a CommonJS consumer",
    wrong: true,
    typeDeclaration: "",
  },
  {
    name: "preserves a generic type-only export without instantiating it",
    wrong: false,
    typeDeclaration: "export type Generic<T> = T;\n",
  },
  {
    name: "preserves a constrained generic type-only export",
    wrong: false,
    typeDeclaration:
      "export interface Generic<T extends { id: string }> { value: T }\n",
  },
])(
  "$name",
  ({ wrong, typeDeclaration }) => {
    mkdirSync(".api-temp", { recursive: true });
    const root = mkdtempSync(".api-temp/consumer-types-");
    try {
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({
          name: "consumer-fixture",
          private: true,
          type: "module",
        }),
      );
      const installed = join(root, "node_modules", manifest.name);
      mkdirSync(installed, { recursive: true });
      const manifestFile = join(installed, "package.json");
      const selected = structuredClone(manifest);
      if (wrong)
        selected.exports["./hooks"].require.types =
          selected.exports["./hooks"].import.types;
      writeFileSync(manifestFile, JSON.stringify(selected));
      for (const entry of Object.values(manifest.exports)) {
        if (typeof entry !== "object") continue;
        for (const condition of [entry.import, entry.require]) {
          const runtime =
            typeof condition === "string" ? condition : condition.default;
          const file = join(
            installed,
            runtime.replace(
              /\.c?js$/,
              runtime.endsWith(".cjs") ? ".d.cts" : ".d.ts",
            ),
          );
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(
            file,
            `${typeDeclaration}export declare const value: string;`,
          );
          writeFileSync(
            join(installed, runtime),
            runtime.endsWith(".cjs")
              ? 'exports.value = "example";'
              : 'export const value = "example";',
          );
        }
      }
      const result = spawnSync(
        process.execPath,
        [
          "scripts/consumer-types.mjs",
          resolve(root),
          resolve("node_modules/typescript/bin/tsc"),
          resolve(manifestFile),
        ],
        { encoding: "utf8" },
      );
      if (wrong) {
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("TS1479");
        expect(result.stderr).toContain(`${manifest.name}/hooks`);
      } else {
        expect(result.status, result.stdout + result.stderr).toBe(0);
        expect(result.stdout).toContain(
          "code exports: CommonJS node16 and ESM types passed",
        );
      }
    } finally {
      rmSync(root, { recursive: true });
    }
  },
  COMPILER_TIMEOUT_MS,
);

it.each([
  { exports: {}, message: "No code exports selected" },
  {
    exports: {
      "./schema.json": "./dist/schema.json",
      "./styles.css": "./dist/styles.css",
    },
    message: "No code exports selected",
  },
  {
    exports: { "./plain": "./dist/plain.js" },
    message:
      "Code export ./plain must declare import and require type conditions",
  },
])("rejects an invalid type selection: $message", ({ exports, message }) => {
  mkdirSync(".api-temp", { recursive: true });
  const root = mkdtempSync(".api-temp/types-invalid-");
  try {
    const manifestFile = resolve(root, "package.json");
    writeFileSync(
      manifestFile,
      JSON.stringify({ name: manifest.name, type: "module", exports }),
    );
    const result = spawnSync(
      process.execPath,
      [
        "scripts/consumer-types.mjs",
        resolve(root),
        resolve("node_modules/typescript/bin/tsc"),
        manifestFile,
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  } finally {
    rmSync(root, { recursive: true });
  }
});
