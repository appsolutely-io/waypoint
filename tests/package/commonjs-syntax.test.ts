import { expect, it } from "vitest";
import { build } from "tsup";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

function fixture(): string {
  mkdirSync(".api-temp", { recursive: true });
  return mkdtempSync(".api-temp/commonjs-syntax-");
}
function check(root: string): SpawnSyncReturns<string> {
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { checkCommonJS } from ${JSON.stringify(pathToFileURL(resolve("scripts/commonjs-syntax.mjs")).href)}; checkCommonJS(process.argv[1]);`,
      resolve(root),
    ],
    { encoding: "utf8" },
  );
}

it.each(["exports", "require", "module", "__filename", "__dirname"])(
  "rejects lexical redeclaration of CommonJS parameter %s",
  (parameter) => {
    const root = fixture();
    try {
      writeFileSync(`${root}/entry.cjs`, `const ${parameter} = 1;`);
      const result = check(root);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("entry.cjs");
      expect(result.stderr).toContain(
        `Identifier '${parameter}' has already been declared`,
      );
    } finally {
      rmSync(root, { recursive: true });
    }
  },
);

it.each([
  "return;",
  "return [exports, require, module, __filename, __dirname];",
])("accepts CommonJS function body %s without executing it", (code) => {
  const root = fixture();
  try {
    writeFileSync(`${root}/entry.cjs`, code);
    const result = check(root);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("1 CommonJS files parsed");
  } finally {
    rmSync(root, { recursive: true });
  }
});

it("parses nested CommonJS entries and lazy chunks without executing them", () => {
  const root = fixture();
  try {
    mkdirSync(`${root}/nested/lazy`, { recursive: true });
    mkdirSync(`${root}/directory.cjs`);
    writeFileSync(`${root}/index.cjs`, 'throw new Error("Must not execute");');
    writeFileSync(
      `${root}/nested/lazy/chunk.cjs`,
      'module.exports = require("absent-runtime-peer");',
    );
    writeFileSync(`${root}/ignored.js`, "not valid JavaScript");
    const result = check(root);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("2 CommonJS files parsed");
  } finally {
    rmSync(root, { recursive: true });
  }
});

it("rejects the minified await optional-chain source after the build transform", async () => {
  const root = fixture();
  try {
    writeFileSync(
      `${root}/faulty.ts`,
      "export async function pick(x: Promise<{y: number} | undefined>) { return(await x)?.y; }",
    );
    await build({
      entry: { faulty: `${root}/faulty.ts` },
      format: ["cjs"],
      splitting: true,
      minify: true,
      platform: "browser",
      target: "es2022",
      dts: false,
      clean: true,
      outDir: `${root}/dist/nested/lazy`,
    });
    expect(
      readFileSync(`${root}/dist/nested/lazy/faulty.cjs`, "utf8"),
    ).toContain("returnawait");
    const result = check(`${root}/dist`);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("faulty.cjs");
    expect(result.stderr).toContain("SyntaxError");
    expect(result.stderr).toContain("Unexpected identifier");
  } finally {
    rmSync(root, { recursive: true });
  }
});

it("rejects an empty CommonJS output selection", () => {
  const root = fixture();
  try {
    writeFileSync(`${root}/only-esm.js`, "export {};");
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("No CommonJS files selected");
  } finally {
    rmSync(root, { recursive: true });
  }
});
