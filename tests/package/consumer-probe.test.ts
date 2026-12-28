import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  cpSync,
  readFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { build } from "esbuild";

import { withExampleServer } from "../../scripts/consumer-example-probe.mjs";

it.each(["stdin", "eval"])("imports the example lifecycle from %s", (mode) => {
  const root = mkdtempSync(resolve(tmpdir(), "example-import-"));
  try {
    const script = resolve("scripts/consumer-example-probe.mjs");
    const code = `import { pathToFileURL } from "node:url";
      const probe = await import(pathToFileURL(process.argv[2]).href);
      console.log(typeof probe.withExampleServer);`;
    const args =
      mode === "stdin"
        ? ["--input-type=module", "-", script]
        : ["--input-type=module", "-e", code, "reader-argument", script];
    const result = spawnSync(process.execPath, args, {
      cwd: root,
      input: mode === "stdin" ? code : undefined,
      encoding: "utf8",
      timeout: 8000,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("function");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("reaps the exported launcher's child when its consumer fails", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "example-lifecycle-"));
  const example = resolve(root, "getting-started");
  const pidFile = resolve(root, "child.pid");
  try {
    cpSync("examples/getting-started", example, { recursive: true });
    const launcher = resolve(example, "start.mjs");
    const source = readFileSync(launcher, "utf8");
    writeFileSync(
      launcher,
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n${source}`,
    );
    await expect(
      withExampleServer(root, () => {
        throw new Error("consumer failure");
      }),
    ).rejects.toThrow("consumer failure");
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
    await expect(
      withExampleServer(root, () => {}, "getting-started/missing.mjs"),
    ).rejects.toThrow("missing.mjs");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Package, DOM and CLI probes start child processes.
const PROBE_TIMEOUT_MS = 15_000;

it(
  "the consumer probe exercises lazy public operations in both module formats",
  async () => {
    mkdirSync(".api-temp", { recursive: true });
    const root = mkdtempSync(".api-temp/consumer-probe-");
    try {
      for (const format of ["esm", "cjs"] as const) {
        const entry = resolve(
          root,
          `index.${format === "esm" ? "mjs" : "cjs"}`,
        );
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
  },
  PROBE_TIMEOUT_MS,
);

it(
  "the packed lazy probe discovers new entries and requires both formats",
  () => {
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
      writeFileSync(`${root}/index.js`, "export {};");
      writeFileSync(`${root}/index.cjs`, "module.exports = {};");
      writeFileSync(
        `${root}/cli.js`,
        'throw new Error("CLI must run separately");',
      );
      writeFileSync(`${root}/shared-types.d.ts`, "export {};");
      for (const entry of ["flow-parser", "form-session", "extra-lazy"]) {
        writeFileSync(`${root}/${entry}.d.ts`, "export {};");
        writeFileSync(`${root}/${entry}.js`, `console.log("esm:${entry}");`);
        writeFileSync(`${root}/${entry}.cjs`, `console.log("cjs:${entry}");`);
      }
      mkdirSync(`${root}/nested`);
      for (const extension of ["js", "cjs"]) {
        writeFileSync(
          `${root}/markdown-ABCDEFGH.${extension}`,
          'document.createElement("i");',
        );
        writeFileSync(
          `${root}/nested/markdown.${extension}`,
          'console.log("markdown chunk");',
        );
        writeFileSync(
          `${root}/chunk-forms.${extension}`,
          'console.log("forms chunk");',
        );
      }
      for (const format of ["esm", "cjs"]) {
        const result = run(format);
        expect(result.status, result.stderr).toBe(0);
        expect(
          result.stdout
            .trim()
            .split("\n")
            .filter((line) => !line.includes("packed runtime files loaded"))
            .sort(),
        ).toEqual(
          ["flow-parser", "form-session", "extra-lazy"]
            .map((entry) => `${format}:${entry}`)
            .concat("markdown chunk", "forms chunk")
            .sort(),
        );
      }
      for (const format of ["esm", "cjs"]) {
        const extension = format === "esm" ? "js" : "cjs";
        writeFileSync(
          `${root}/nested/markdown.${extension}`,
          'throw new Error("Broken packed Markdown");',
        );
        const broken = run(format);
        expect(broken.status).toBe(1);
        expect(broken.stderr).toContain("Broken packed Markdown");
        writeFileSync(
          `${root}/nested/markdown.${extension}`,
          format === "esm" ? "export {};" : "module.exports = {};",
        );
      }
      rmSync(`${root}/extra-lazy.cjs`);
      const missing = run("cjs");
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain("extra-lazy.cjs");
    } finally {
      rmSync(root, { recursive: true });
    }
  },
  PROBE_TIMEOUT_MS,
);

it(
  "the installed CLI probe runs conformance and rejects a false success",
  async () => {
    mkdirSync(".api-temp", { recursive: true });
    const root = mkdtempSync(".api-temp/consumer-cli-");
    try {
      writeFileSync(
        `${root}/package.json`,
        JSON.stringify({
          type: "module",
          bin: { "waypoint-conformance": "./installed-cli.js" },
        }),
      );
      const bundle = await build({
        entryPoints: ["src/cli.ts"],
        bundle: true,
        format: "esm",
        platform: "node",
        write: false,
        logLevel: "silent",
      });
      writeFileSync(
        `${root}/installed-cli.js`,
        bundle.outputFiles[0]!.contents,
      );
      const run = () =>
        spawnSync(
          process.execPath,
          ["--import", "tsx", "scripts/consumer-cli-probe.mts", resolve(root)],
          { encoding: "utf8" },
        );
      const result = run();
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toContain("installed CLI conformance passed");
      writeFileSync(
        `${root}/installed-cli.js`,
        "console.log(JSON.stringify({ passed: false }));",
      );
      const broken = run();
      expect(broken.status).toBe(1);
      expect(broken.stderr).toContain(
        "Installed conformance command must pass",
      );
      writeFileSync(
        `${root}/installed-cli.js`,
        "console.log(JSON.stringify({ passed: true })); process.exitCode = 1;",
      );
      const nonzero = run();
      expect(nonzero.status).toBe(1);
      expect(nonzero.stderr).toContain("Command failed");
      expect(nonzero.stdout).not.toContain("installed CLI conformance passed");
    } finally {
      rmSync(root, { recursive: true });
    }
  },
  PROBE_TIMEOUT_MS,
);

it.each([{}, { bin: {} }])(
  "rejects a manifest with no CLI commands: %j",
  (manifest) => {
    mkdirSync(".api-temp", { recursive: true });
    const root = mkdtempSync(".api-temp/cli-empty-");
    try {
      writeFileSync(`${root}/package.json`, JSON.stringify(manifest));
      const result = spawnSync(
        process.execPath,
        ["--import", "tsx", "scripts/consumer-cli-probe.mts", resolve(root)],
        { encoding: "utf8" },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("No installed CLI commands selected");
    } finally {
      rmSync(root, { recursive: true });
    }
  },
);

it.each(["working", "missing folder"] as const)(
  "checks the example probe through a symlink with %s",
  (mode) => {
    const root = mkdtempSync(resolve(tmpdir(), "example-symlink-"));
    try {
      const link = resolve(root, "probe.mjs");
      symlinkSync(resolve("scripts/consumer-example-probe.mjs"), link);
      if (mode === "working")
        cpSync("examples/getting-started", resolve(root, "getting-started"), {
          recursive: true,
        });
      const result = spawnSync(
        process.execPath,
        [link, mode === "working" ? root : resolve(root, "missing-reader")],
        { encoding: "utf8", timeout: 8000 },
      );
      expect(result.status, result.stderr).toBe(mode === "working" ? 0 : 1);
      if (mode === "working")
        expect(result.stdout).toContain("Copied example launcher passed");
      else expect(result.stderr).toContain("missing-reader");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("the consumer matrix invokes the copied example launcher probe", () => {
  const source = readFileSync("scripts/consumer.mjs", "utf8");
  expect(source).toContain('resolve("scripts/consumer-example-probe.mjs")');
  expect(
    /assert\.ok\(\s*exampleOutput\.split\(\/\\r\?\\n\/\)\.includes\(EXAMPLE_PROBE_SUCCESS\)/.test(
      source,
    ),
  ).toBe(true);
  expect(
    source.includes('join(installedRoot, "examples/getting-started")'),
  ).toBe(true);
  expect(source.includes('resolve("examples/getting-started")')).toBe(false);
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
