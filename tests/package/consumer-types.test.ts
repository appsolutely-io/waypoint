import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import manifest from "../../package.json";

it("every code export compiles in CommonJS node16 and ESM consumers", () => {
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
    writeFileSync(manifestFile, JSON.stringify(manifest));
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
        writeFileSync(file, "export declare const value: string;");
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
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain(
      "code exports: CommonJS node16 and ESM types passed",
    );
    const wrong = structuredClone(manifest);
    wrong.exports["./hooks"].require.types =
      wrong.exports["./hooks"].import.types;
    writeFileSync(manifestFile, JSON.stringify(wrong));
    const mismatch = spawnSync(
      process.execPath,
      [
        "scripts/consumer-types.mjs",
        resolve(root),
        resolve("node_modules/typescript/bin/tsc"),
        resolve(manifestFile),
      ],
      { encoding: "utf8" },
    );
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr).toContain("TS1479");
    expect(mismatch.stderr).toContain(`${manifest.name}/hooks`);
  } finally {
    rmSync(root, { recursive: true });
  }
});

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
