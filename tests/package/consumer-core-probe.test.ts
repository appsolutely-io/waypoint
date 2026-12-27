import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import buildEntries from "../../scripts/build-entries.json";

it.each(["esm", "cjs"])(
  "checks %s core lazy entries without a DOM or loading UI files",
  (format) => {
    mkdirSync(".api-temp", { recursive: true });
    const root = mkdtempSync(".api-temp/core-probe-");
    const extension = format === "esm" ? "js" : "cjs";
    const run = () =>
      spawnSync(
        process.execPath,
        ["scripts/consumer-lazy-probe.mjs", resolve(root), format, "core"],
        { encoding: "utf8" },
      );
    try {
      writeFileSync(`${root}/package.json`, '{"type":"module"}');
      for (const entry of Object.keys(buildEntries).filter(
        (name) => !name.includes("/"),
      )) {
        writeFileSync(`${root}/${entry}.d.ts`, "export {};");
        writeFileSync(`${root}/${entry}.d.cts`, "export {};");
        writeFileSync(`${root}/${entry}.${extension}`, "void 0;");
      }
      writeFileSync(
        `${root}/form-session.${extension}`,
        'if (typeof window !== "undefined" || typeof document !== "undefined") throw new Error("Core received a DOM");',
      );
      mkdirSync(`${root}/react`);
      writeFileSync(
        `${root}/react/index.${extension}`,
        'throw new Error("UI loaded before peers");',
      );
      const clean = run();
      expect(clean.status, clean.stderr).toBe(0);
      expect(clean.stdout).toContain("core runtime files loaded without DOM");
      const declaration = `${root}/form-session.d.${format === "esm" ? "ts" : "cts"}`;
      rmSync(declaration);
      const missing = run();
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain(
        "Missing core declaration: form-session",
      );
      writeFileSync(declaration, "export {};");
      writeFileSync(`${root}/form-session.${extension}`, "window.core = true;");
      const browser = run();
      expect(browser.status).toBe(1);
      expect(browser.stderr).toContain("window is not defined");
      writeFileSync(
        `${root}/form-session.${extension}`,
        format === "esm"
          ? 'import "missing-optional-ui-peer";'
          : 'require("missing-optional-ui-peer");',
      );
      const peer = run();
      expect(peer.status).toBe(1);
      expect(peer.stderr).toContain("missing-optional-ui-peer");
    } finally {
      rmSync(root, { recursive: true });
    }
  },
);
