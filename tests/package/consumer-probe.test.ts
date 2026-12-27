import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  cpSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { build } from "esbuild";

it("the consumer probe exercises lazy public operations in both module formats", async () => {
  mkdirSync(".api-temp", { recursive: true });
  const root = mkdtempSync(".api-temp/consumer-probe-");
  try {
    for (const format of ["esm", "cjs"] as const) {
      const entry = resolve(root, `index.${format === "esm" ? "mjs" : "cjs"}`);
      const bundle = await build({
        entryPoints: ["src/index.ts"],
        bundle: true,
        format,
        write: false,
        logLevel: "silent",
      });
      writeFileSync(entry, bundle.outputFiles[0]!.contents);
      const result = spawnSync(
        process.execPath,
        ["scripts/consumer-probe.mjs", format, entry],
        { encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(
        `${format}: lazy package operations passed`,
      );
    }
  } finally {
    rmSync(root, { recursive: true });
  }
});

it("the packed lazy probe discovers new entries and requires both formats", () => {
  mkdirSync(".api-temp", { recursive: true });
  const root = mkdtempSync(".api-temp/lazy-probe-");
  const run = (format: string) =>
    spawnSync(
      process.execPath,
      ["scripts/consumer-lazy-probe.mjs", resolve(root), format],
      { encoding: "utf8" },
    );
  try {
    writeFileSync(`${root}/package.json`, '{"type":"module"}');
    writeFileSync(`${root}/index.d.ts`, "export {};");
    writeFileSync(`${root}/index.js`, 'throw new Error("Eager entry");');
    writeFileSync(`${root}/index.cjs`, 'throw new Error("Eager entry");');
    writeFileSync(`${root}/shared-types.d.ts`, "export {};");
    for (const entry of ["flow-parser", "form-session", "extra-lazy"]) {
      writeFileSync(`${root}/${entry}.d.ts`, "export {};");
      writeFileSync(`${root}/${entry}.js`, `console.log("esm:${entry}");`);
      writeFileSync(`${root}/${entry}.cjs`, `console.log("cjs:${entry}");`);
    }
    for (const format of ["esm", "cjs"]) {
      const result = run(format);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim().split("\n").sort()).toEqual(
        ["flow-parser", "form-session", "extra-lazy"]
          .map((entry) => `${format}:${entry}`)
          .sort(),
      );
    }
    rmSync(`${root}/extra-lazy.cjs`);
    const missing = run("cjs");
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("extra-lazy.cjs");
  } finally {
    rmSync(root, { recursive: true });
  }
});

it("the consumer matrix invokes the copied example launcher probe", () => {
  const source = readFileSync("scripts/consumer.mjs", "utf8");
  expect(source).toContain('resolve("scripts/consumer-example-probe.mjs")');
});

it.each(["working", "broken import", "no readiness"])(
  "checks the actual copied launcher with %s and reaps its child",
  (mode) => {
    const root = mkdtempSync(resolve(tmpdir(), "example-consumer-"));
    const example = resolve(root, "getting-started");
    const pidFile = resolve(root, "child.pid");
    try {
      cpSync("examples/getting-started", example, { recursive: true });
      if (mode === "broken import") {
        const launcher = resolve(example, "start.mjs");
        const source = readFileSync(launcher, "utf8");
        expect(source).toContain('"./server.mjs"');
        writeFileSync(
          launcher,
          source.replace('"./server.mjs"', '"./missing-launcher-import.mjs"'),
        );
      }
      if (mode === "no readiness")
        writeFileSync(
          resolve(example, "start.mjs"),
          `
        import { writeFileSync } from "node:fs";
        writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
        console.error("launcher readiness diagnostic");
        setInterval(() => {}, 1000);
      `,
        );
      const result = spawnSync(
        process.execPath,
        ["scripts/consumer-example-probe.mjs", root],
        { encoding: "utf8", timeout: 8000 },
      );
      if (mode === "working") {
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain("Copied example launcher passed");
      } else {
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(
          mode === "broken import"
            ? "missing-launcher-import.mjs"
            : "launcher readiness diagnostic",
        );
      }
      if (mode === "no readiness") {
        const pid = Number(readFileSync(pidFile, "utf8"));
        let running = true;
        try {
          process.kill(pid, 0);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          running = false;
        }
        expect(running).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true });
    }
  },
);
