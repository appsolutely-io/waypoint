import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import manifest from "../../package.json";

const childTimeoutMs = 8000;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

function measurement(name: string, size: number, sizeLimit = 2000) {
  return { name, size, sizeLimit, passed: size <= sizeLimit };
}

function runSize({
  output,
  childStatus = 0,
  childAction = "",
  names = ["core", "lazy"],
  limit = 2000,
  missingMeasurementModule = false,
  wrongNode = false,
  throughNpm = false,
  build = "present",
}: {
  output?: unknown;
  childStatus?: number;
  childAction?: string;
  names?: string[];
  limit?: number;
  missingMeasurementModule?: boolean;
  wrongNode?: boolean;
  throughNpm?: boolean;
  build?: "present" | "missing" | "missing metafile" | "uncovered";
}) {
  const root = mkdtempSync(join(tmpdir(), "waypoint-size-"));
  roots.push(root);
  writeFileSync(join(root, "package.json"), JSON.stringify(manifest));
  mkdirSync(join(root, "scripts"));
  for (const file of [
    "size.mjs",
    "size-runtime.cjs",
    "size-limits.mjs",
    "size-budgets.cjs",
  ]) {
    const source = resolve("scripts", file);
    if (!existsSync(source)) continue;
    const target = join(root, "scripts", file);
    if (missingMeasurementModule && file === "size-limits.mjs") continue;
    if (missingMeasurementModule && file === "size.mjs")
      copyFileSync(source, target);
    else symlinkSync(source, target);
  }
  const budgets = names
    .map(
      (name) =>
        `{ name: ${JSON.stringify(name)}, limit: "${limit} B", path: "dist/index.js" }`,
    )
    .join(", ");
  writeFileSync(
    join(root, ".size-limit.cjs"),
    `const { withSharedChunks } = require("./scripts/size-budgets.cjs");
    module.exports = withSharedChunks([${budgets}], { dist: "dist", shared: [] });`,
  );
  if (build !== "missing") {
    mkdirSync(join(root, "dist"));
    const outputs: Record<string, { inputs: object; imports: unknown[] }> = {};
    const files =
      build === "uncovered" ? ["index.js", "uncovered.js"] : ["index.js"];
    for (const file of files) {
      writeFileSync(join(root, "dist", file), "export {};");
      outputs[`dist/${file}`] = { inputs: {}, imports: [] };
    }
    if (build !== "missing metafile")
      writeFileSync(
        join(root, "dist/metafile-esm.json"),
        JSON.stringify({ outputs }),
      );
  }
  mkdirSync(join(root, "node_modules/size-limit"), { recursive: true });
  mkdirSync(join(root, "node_modules/.bin"));
  const child = join(root, "node_modules/size-limit/bin.js");
  writeFileSync(
    child,
    `#!${process.execPath}
    require("node:fs").writeFileSync("measured", "yes");
    const legacy = process.argv.length === 2;
    if (!legacy && (process.argv[2] !== "--config" || process.argv[4] !== "--json")) process.exit(1);
    try { require(legacy ? "../../.size-limit.cjs" : process.argv[3]); } catch (error) {
      console.log(JSON.stringify({ error: error.message }));
      process.exit(1);
    }
    ${childAction}
    ${output === undefined ? "" : `console.log(${JSON.stringify(JSON.stringify(output))});`}
    process.exit(${childStatus});`,
    { mode: 0o700 },
  );
  symlinkSync(child, join(root, "node_modules/.bin/size-limit"));
  const preload = join(root, "runtime.cjs");
  writeFileSync(
    preload,
    `if (/[/\\\\]size(?:-runtime)?\\.(?:cjs|mjs)$/.test(process.argv[1] ?? "")) {
      Object.defineProperty(process.versions, "node", { value: "24.0.0" });
    }`,
  );
  const result = spawnSync(
    throughNpm ? "npm" : "/bin/sh",
    throughNpm ? ["run", "size"] : ["-c", manifest.scripts.size],
    {
      cwd: root,
      encoding: "utf8",
      timeout: childTimeoutMs,
      env: {
        ...process.env,
        PATH: `${join(root, "node_modules/.bin")}:${process.env.PATH ?? ""}`,
        ...(wrongNode && {
          NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require=${JSON.stringify(preload)}`,
        }),
      },
    },
  );
  if (result.error) throw result.error;
  return { ...result, measured: existsSync(join(root, "measured")) };
}

it("prints every entry at or below its reference limit", () => {
  const result = runSize({
    throughNpm: true,
    output: [measurement("core", 1999), measurement("lazy", 2000)],
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("core | 1999 | 2000");
  expect(result.stdout).toContain("lazy | 2000 | 2000");
});

it.each([
  { size: 2001, excess: 1, percent: "0.05%", status: 0, marker: "OVER" },
  { size: 2100, excess: 100, percent: "5.00%", status: 0, marker: "OVER" },
  { size: 2101, excess: 101, percent: "5.05%", status: 1, marker: "FAILED" },
])(
  "reports $size B as $marker and exits $status",
  ({ size, excess, percent, status, marker }) => {
    const result = runSize({
      output: [measurement("core", size)],
      childStatus: 1,
      names: ["core"],
    });
    expect(result.status, result.stderr).toBe(status);
    expect(result.stdout).toContain(
      `core | ${size} | 2000 | ${excess} | ${percent} | ${marker}`,
    );
  },
);

it("shows a positive overrun when its percentage rounds to zero", () => {
  const result = runSize({
    names: ["testing"],
    limit: 102800,
    output: [measurement("testing", 102801, 102800)],
    childStatus: 1,
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain(
    "testing | 102801 | 102800 | 1 | <0.01% | OVER",
  );
});

it("identifies a threshold breach that rounds to 5.00%", () => {
  const result = runSize({
    names: ["react"],
    limit: 65700,
    output: [measurement("react", 68986, 65700)],
    childStatus: 1,
  });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toContain(
    "react | 68986 | 65700 | 3286 | >5% | FAILED",
  );
});

it("reports a measurement module load failure before spawning the child", () => {
  const result = runSize({ missingMeasurementModule: true });
  expect(result.status, result.stderr).toBe(3);
  expect(result.stderr).toContain("size-limits.mjs");
  expect(result.measured).toBe(false);
});

it("prints both types of overrun and exits 1", () => {
  const result = runSize({
    output: [measurement("core", 2100), measurement("lazy", 2101)],
    childStatus: 1,
  });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toContain("core | 2100 | 2000 | 100 | 5.00% | OVER");
  expect(result.stdout).toContain("lazy | 2101 | 2000 | 101 | 5.05% | FAILED");
});

it("exits 1 when an acceptable entry follows a failed one", () => {
  const result = runSize({
    output: [measurement("core", 2101), measurement("lazy", 10)],
    childStatus: 1,
  });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toContain("core | 2101 | 2000 | 101 | 5.05% | FAILED");
  expect(result.stdout).toContain("lazy | 10 | 2000 | 0 | 0.00% | OK");
});

it("rejects the wrong Node major before measurement", () => {
  const result = runSize({ wrongNode: true });
  expect(result.status).not.toBe(0);
  expect(result.measured).toBe(false);
  expect(result.stderr).toContain(
    "Size measurements require Node.js 22 to match CI; found 24.0.0. Switch to Node.js 22 and rerun npm run size.",
  );
});

it.each([
  {
    childAction: 'throw new Error("measurement crashed");',
    diagnostic: "measurement crashed",
  },
  {
    childAction: 'process.kill(process.pid, "SIGKILL");',
    diagnostic: "SIGKILL",
  },
  { diagnostic: "did not return measurement JSON" },
  {
    childAction: 'console.log("{broken");',
    diagnostic: "did not return measurement JSON",
  },
  {
    output: { error: "cannot measure" },
    childStatus: 1,
    diagnostic: "cannot measure",
  },
  {
    output: [measurement("core", 2101)],
    childStatus: 0,
    diagnostic: "exit status disagrees",
  },
  {
    output: [measurement("core", 2000)],
    childStatus: 1,
    diagnostic: "exit status disagrees",
  },
])(
  "reports child failure containing $diagnostic",
  ({ diagnostic, ...options }) => {
    const result = runSize({ names: ["core"], ...options });
    expect(result.status, result.stderr).toBe(3);
    expect(result.stderr).toContain(diagnostic);
  },
);

it.each([
  { output: [measurement("core", 2000)], diagnostic: "budgets do not match" },
  {
    output: [measurement("core", 2000), measurement("core", 2000)],
    diagnostic: "Duplicate size-limit measurement for core",
  },
  {
    output: [measurement("core", 2000), { name: "lazy", passed: false }],
    childStatus: 1,
    diagnostic: "No size-limit measurement for lazy",
  },
  {
    output: [measurement("core", 2000), measurement("lazy", 0)],
    diagnostic: "No size-limit measurement for lazy",
  },
  {
    output: [{ ...measurement("core", 2000), sizeLimit: null, passed: false }],
    childStatus: 1,
    diagnostic: "Invalid size-limit measurement for core",
  },
  {
    output: [{ size: 10, sizeLimit: 2000, passed: true }],
    diagnostic: "A size-limit measurement has no name",
  },
  { output: [], diagnostic: "Missing size-limit measurements" },
])(
  "rejects incomplete or invalid measurements ($diagnostic)",
  ({ diagnostic, ...options }) => {
    const result = runSize(options);
    expect(result.status, result.stderr).toBe(3);
    expect(result.stderr).toContain(diagnostic);
  },
);

it.each([
  ["missing", "Size Limit can’t find files at dist/index.js"],
  [
    "missing metafile",
    "dist/metafile-esm.json is missing: run the build again",
  ],
] as const)("reports a build with %s outputs", (build, diagnostic) => {
  const result = runSize({ build });
  expect(result.status, result.stderr).toBe(3);
  expect(result.stderr).toContain(diagnostic);
  expect(result.stderr).toContain("Run npm run build");
  expect(result.measured).toBe(false);
});

it("reports an output with no budget", () => {
  const result = runSize({ build: "uncovered" });
  expect(result.status, result.stderr).toBe(3);
  expect(result.stderr).toContain("No size budget measures uncovered.js");
});
