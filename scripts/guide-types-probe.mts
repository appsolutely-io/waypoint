import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createGuideTypecheck,
  extractGuide,
  guidePath,
  prepareGuide,
} from "../tests/support/getting-started-guide.js";

const { root } = prepareGuide(
  extractGuide(readFileSync(guidePath, "utf8")),
  process.argv[2],
);
try {
  const pageFile = join(root, "main.tsx");
  const original = readFileSync(pageFile, "utf8");
  const renamed = original.replace(
    "createBrowserPlatform,",
    "createMissingPlatform,",
  );
  assert.notEqual(renamed, original, "Renamed page import mutation applied");
  const check = createGuideTypecheck(root);
  let previous: ReturnType<typeof check> | undefined;
  for (const [name, source] of [
    ["good", original],
    ["renamed", renamed],
    ["optional", `${original}\nimport type {ButtonProps} from "antd";\n`],
  ] as const) {
    writeFileSync(pageFile, source);
    const start = performance.now();
    const result = check(name === "good" ? [] : [pageFile]);
    const ms = Math.round(performance.now() - start);
    if (name === "good") assert.equal(result.status, 0, result.output);
    else {
      assert.notEqual(result.status, 0);
      assert.match(
        result.output,
        name === "renamed"
          ? /createMissingPlatform/
          : /Cannot find module 'antd'/,
      );
    }
    const before = new Set(previous?.program.getSourceFiles() ?? []);
    const reused = result.program
      .getSourceFiles()
      .filter((source) => before.has(source)).length;
    if (previous)
      assert.ok(reused > 0, "Unchanged declaration SourceFiles are reused");
    console.log(JSON.stringify({ name, ms, status: result.status, reused }));
    previous = result;
  }
  console.log(
    "Guide packed declarations: good, renamed and optional-peer checks passed",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
