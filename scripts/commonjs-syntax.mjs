import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { compileFunction } from "node:vm";

export function checkCommonJS(root) {
  const started = performance.now();
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".cjs"))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  assert.ok(files.length > 0, "No CommonJS files selected for syntax checks");
  for (const file of files) {
    const code = readFileSync(file, "utf8");
    try {
      compileFunction(
        code,
        ["exports", "require", "module", "__filename", "__dirname"],
        { filename: file },
      );
    } catch (error) {
      throw new SyntaxError(
        `CommonJS syntax error in ${file}: ${error.message}`,
        { cause: error },
      );
    }
  }
  console.log(
    `${files.length} CommonJS files parsed in ${(performance.now() - started).toFixed(2)} ms`,
  );
}
