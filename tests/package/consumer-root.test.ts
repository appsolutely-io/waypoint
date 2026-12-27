import { expect, it } from "vitest";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

function run(output?: string, fail = false): SpawnSyncReturns<string> {
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {withConsumerRoot} from ${JSON.stringify(pathToFileURL(resolve("scripts/consumer-root.mjs")).href)}; import {writeFileSync} from "node:fs"; withConsumerRoot(process.argv[1] || undefined, root => { console.log("PROBE="+root); writeFileSync(root+"/marker", "kept"); if(process.argv[2] === "fail") throw new Error("sentinel failure"); });`,
      output ?? "",
      fail ? "fail" : "pass",
    ],
    { encoding: "utf8" },
  );
}

it("removes an automatic system temporary root after success", () => {
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  const root = /^PROBE=(.+)$/m.exec(result.stdout)?.[1];
  expect(root).toBeTruthy();
  expect(existsSync(root!)).toBe(false);
  expect(result.stdout).toContain("Removed temporary consumer root");
});

it("retains and names an automatic root after failure", () => {
  const result = run(undefined, true);
  const root = /Consumer files retained at (.+)/.exec(result.stderr)?.[1];
  try {
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("sentinel failure");
    expect(root).toBeTruthy();
    expect(existsSync(join(root!, "marker"))).toBe(true);
  } finally {
    if (root) rmSync(root, { recursive: true });
  }
});

it("refuses nonexistent roots before creating folders, including symlink parents", () => {
  const parent = mkdtempSync(join(tmpdir(), "consumer-root-parent-"));
  try {
    const bad = join(parent, "bad");
    mkdirSync(join(bad, "node_modules"), { recursive: true });
    const alias = join(parent, "alias");
    symlinkSync(bad, alias, "dir");
    for (const base of [bad, alias]) {
      const target = join(base, "refused/deep");
      const result = run(target);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(realpathSync(bad));
      expect(existsSync(join(bad, "refused"))).toBe(false);
      expect(result.stderr).not.toContain("Consumer files retained");
    }
  } finally {
    rmSync(parent, { recursive: true });
  }
});

it("keeps explicit output and rejects canonical ancestors containing node_modules", () => {
  const parent = mkdtempSync(join(tmpdir(), "consumer-root-test-"));
  try {
    const output = join(parent, "parent/output");
    const positive = run(output);
    expect(positive.status, positive.stderr).toBe(0);
    expect(existsSync(join(output, "marker"))).toBe(true);
    mkdirSync(join(parent, "parent/node_modules"));
    const alias = join(parent, "alias");
    symlinkSync(output, alias, "dir");
    for (const target of [output, alias]) {
      const refused = run(target);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(
        `Consumer root inherits node_modules from ${realpathSync(join(parent, "parent"))}`,
      );
      expect(refused.stdout).not.toContain("PROBE=");
      expect(refused.stderr).not.toContain("Consumer files retained");
    }
  } finally {
    rmSync(parent, { recursive: true });
  }
});
