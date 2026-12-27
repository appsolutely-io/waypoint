import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { createFixtureServer } from "../fixtures/server/index.ts";

const root = resolve(process.argv[2]!);
const manifest = JSON.parse(
  readFileSync(resolve(root, "package.json"), "utf8"),
) as { bin: Record<string, string> };
const commands = Object.values(manifest.bin ?? {});
assert.ok(commands.length > 0, "No installed CLI commands selected");
const fixture = await createFixtureServer({ testMode: true });
try {
  for (const entry of commands) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [resolve(root, entry), fixture.url],
      { timeout: 60_000 },
    );
    const result = JSON.parse(stdout) as { passed: boolean };
    assert.equal(
      result.passed,
      true,
      "Installed conformance command must pass",
    );
  }
  console.log("installed CLI conformance passed");
} finally {
  await fixture.close();
}
