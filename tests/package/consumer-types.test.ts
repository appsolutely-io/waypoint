import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import manifest from "../../package.json";

it("every code export compiles in CommonJS node16 and ESM consumers", () => {
  mkdirSync(".api-temp", { recursive: true });
  const root = mkdtempSync(".api-temp/consumer-types-");
  try {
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
  } finally {
    rmSync(root, { recursive: true });
  }
});
