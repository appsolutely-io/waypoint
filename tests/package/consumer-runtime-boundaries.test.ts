import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

// Runtime loading and the isolated DOM probe run in child processes.
const RUNTIME_TIMEOUT_MS = 15_000;
it.each(["esm", "cjs"])(
  "checks %s packed files without broad DOM exemptions",
  (format) => {
    mkdirSync(".api-temp", { recursive: true });
    const root = mkdtempSync(".api-temp/runtime-boundaries-");
    const extension = format === "esm" ? "js" : "cjs";
    const markdown = `${root}/markdown-ABCDEFGH.${extension}`;
    const entry = `${root}/index.${extension}`;
    const noBrowser =
      'if (typeof window !== "undefined" || typeof document !== "undefined") throw new Error("Unexpected DOM in plain Node check");';
    const run = () =>
      spawnSync(
        process.execPath,
        ["scripts/consumer-lazy-probe.mjs", resolve(root), format],
        { encoding: "utf8" },
      );
    try {
      writeFileSync(`${root}/package.json`, '{"type":"module"}');
      writeFileSync(entry, noBrowser);
      writeFileSync(markdown, 'document.createElement("i");');
      writeFileSync(
        `${root}/markdown-options-ABCDEFGH.${extension}`,
        noBrowser,
      );
      const clean = run();
      expect(clean.status, clean.stderr).toBe(0);
      writeFileSync(
        markdown,
        'document.createElement("i"); window.loaded = true;',
      );
      const needsWindow = run();
      expect(needsWindow.status).toBe(1);
      expect(needsWindow.stderr).toContain("window is not defined");
      writeFileSync(markdown, 'document.createElement("i");');
      writeFileSync(entry, "window.loaded = true;");
      const badEntry = run();
      expect(badEntry.status).toBe(1);
      expect(badEntry.stderr).toContain("window is not defined");
      writeFileSync(entry, noBrowser);
      writeFileSync(markdown, "void 0;");
      const stale = run();
      expect(stale.status).toBe(1);
      expect(stale.stderr).toContain("DOM exception no longer needed");
      writeFileSync(
        markdown,
        'throw new Error("Unrelated initialization failure");',
      );
      const unrelated = run();
      expect(unrelated.status).toBe(1);
      expect(unrelated.stderr).toContain("Unrelated initialization failure");
      rmSync(markdown);
      const missing = run();
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain(
        "Expected one packed DOM exception for source entry markdown",
      );
    } finally {
      rmSync(root, { recursive: true });
    }
  },
  RUNTIME_TIMEOUT_MS,
);

it.each(["all", "core"])("rejects an empty %s lazy-file selection", (phase) => {
  mkdirSync(".api-temp", { recursive: true });
  const root = mkdtempSync(".api-temp/runtime-empty-");
  try {
    const result = spawnSync(
      process.execPath,
      ["scripts/consumer-lazy-probe.mjs", resolve(root), "esm", phase],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("No runtime files selected");
  } finally {
    rmSync(root, { recursive: true });
  }
});
