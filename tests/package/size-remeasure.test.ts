import { afterEach, expect, it, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runRemeasure } from "../../scripts/size-remeasure.mjs";
import { spawnSync } from "node:child_process";
import {
  proposeBudgets,
  rewriteLimits,
  roundLimit,
} from "../../scripts/size-remeasure-utils.mjs";

const measurement = (name: string, size: number, sizeLimit: number) => ({
  name,
  size,
  sizeLimit,
  passed: size <= sizeLimit,
});

it.each([
  [0, 0],
  [1, 100],
  [2000, 2100],
  [2001, 2200],
  [33202, 34900],
  [83402, 87600],
])("%i measured bytes propose %i bytes", (size, limit) => {
  expect(roundLimit(size)).toBe(limit);
});

it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])(
  "rejects an invalid measured byte count of %s",
  (size) => {
    expect(() => roundLimit(size)).toThrow("byte count");
  },
);

it("compares exact bytes to the original limit, including equality", () => {
  expect(
    proposeBudgets([
      measurement("below", 1900, 2000),
      measurement("equal", 2000, 2000),
      measurement("over", 2001, 2000),
    ]),
  ).toEqual([
    {
      name: "below",
      currentLimit: 2000,
      size: 1900,
      proposedLimit: 2000,
      overLimit: false,
    },
    {
      name: "equal",
      currentLimit: 2000,
      size: 2000,
      proposedLimit: 2100,
      overLimit: false,
    },
    {
      name: "over",
      currentLimit: 2000,
      size: 2001,
      proposedLimit: 2200,
      overLimit: true,
    },
  ]);
});

it.each([
  [],
  { error: "measurement failed" },
  [{ name: "entry", passed: false }],
  [measurement("entry", 1, 2), measurement("entry", 1, 2)],
  [{ ...measurement("entry", 1, 2), passed: false }],
  [{ ...measurement("entry", 1, 2), sizeLimit: -1 }],
  [{ ...measurement("entry", 1, 2), name: "" }],
])("rejects incomplete or inconsistent measurement JSON (%j)", (input) => {
  expect(() => proposeBudgets(input)).toThrow("measurement");
});

const config = [
  '// name: "entry", limit: "99 KB" is an example, not a budget.',
  'const note = \'{name: "entry", limit: "99 KB"}\';',
  "const budgets = [",
  "  {",
  '    name: "entry",',
  '    ignore: ["./lazy-*"],',
  '    // A brace } and limit: "99 KB" must stay unchanged.',
  '    limit: "2.0 KB",',
  "  },",
  "];",
  "module.exports = withSharedChunks(budgets, {",
  "  shared: [",
  "    { name: 'lazy shared', source: 'src/shared.ts', limit: '366 B' },",
  '    { limit: "12.611 kB", name: "formatter" },',
  "  ],",
  "});",
  "",
].join("\n");
const proposals = () =>
  proposeBudgets([
    measurement("entry", 2001, 2000),
    measurement("lazy shared", 356, 366),
    measurement("formatter", 10000, 12611),
  ]);

it("replaces only literal increases, preserving quotes, units and comments", () => {
  const rewritten = rewriteLimits(config, proposals());
  expect(rewritten.source).toBe(
    config
      .replace('limit: "2.0 KB"', 'limit: "2.2 KB"')
      .replace("limit: '366 B'", "limit: '400 B'"),
  );
  expect(rewritten.changes).toEqual([
    expect.objectContaining({
      name: "entry",
      line: 8,
      previous: "2.0 KB",
      limit: "2.2 KB",
    }),
    expect.objectContaining({
      name: "lazy shared",
      line: 13,
      previous: "366 B",
      limit: "400 B",
    }),
  ]);
  expect(() => rewriteLimits(rewritten.source, proposals())).toThrow("changed");
  const remeasured = proposeBudgets([
    measurement("entry", 2001, 2200),
    measurement("lazy shared", 356, 400),
    measurement("formatter", 10000, 12611),
  ]);
  expect(rewriteLimits(rewritten.source, remeasured).changes).toEqual([]);
});

it("leaves equal or lower proposals unchanged", () => {
  const rows = proposeBudgets([
    measurement("entry", 1900, 2000),
    measurement("lazy shared", 200, 366),
    measurement("formatter", 10000, 12611),
  ]);
  expect(rewriteLimits(config, rows)).toEqual({ source: config, changes: [] });
});

it("keeps CRLF and can add the fractional digit a whole-kilobyte limit needs", () => {
  const source = "module.exports = [{ name: 'entry', limit: '2 KB' }];\r\n";
  const rows = proposeBudgets([measurement("entry", 2000, 2000)]);
  expect(rewriteLimits(source, rows).source).toBe(
    source.replace("2 KB", "2.1 KB"),
  );
});

it.each([
  config.replace('\n    name: "entry",', '\n    name: "different",'),
  config.replace('limit: "2.0 KB"', 'limit: "3.0 KB"'),
  config.replace('limit: "2.0 KB"', "limit: getLimit()"),
  config + '\nconst duplicate = {name: "entry", limit: "2.0 KB"};',
  config + '\nconst extra = {name: "extra", limit: "1 KB"};',
  config + "\nconst broken = {",
])(
  "refuses ambiguous, incomplete or changed config before rewriting (%#)",
  (source) => {
    expect(() => rewriteLimits(source, proposals())).toThrow();
  },
);

it("matches every production budget, including the shared-chunk declarations", () => {
  const source = readFileSync(resolve(".size-limit.cjs"), "utf8");
  const entries = [
    ...source.matchAll(/name: "([^"]+)"[\s\S]*?limit: "([\d.]+) (k?b)"/gi),
  ];
  expect(entries.length).toBeGreaterThan(30);
  const rows = proposeBudgets(
    entries.map(([, name, amount, unit]) => {
      const sizeLimit = Math.round(
        Number(amount) * (unit!.toLowerCase() === "kb" ? 1000 : 1),
      );
      return measurement(name!, sizeLimit, sizeLimit);
    }),
  );
  const rewritten = rewriteLimits(source, rows);
  expect(rewritten.changes.length).toBe(rows.length);
  expect(rewritten.source).toContain('name: "lazy conversation pages"');
});

const run = (...args: string[]) =>
  spawnSync(
    process.execPath,
    [resolve("scripts/size-remeasure.mjs"), ...args],
    { encoding: "utf8" },
  );

it("shows help without measuring or requiring Node 22", () => {
  const result = run("--help");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Usage: npm run size:remeasure -- [--write]");
});

it.each([
  ["--unknown"],
  ["--write", "--write"],
  ["--help", "--write"],
  ["write"],
])("rejects invalid arguments %j with exit 2 before measuring", (...args) => {
  const result = run(...args);
  expect(result.status, result.stderr).toBe(2);
  expect(result.stderr).toContain("Usage: npm run size:remeasure -- [--write]");
});

it("gives the exact Node 22 invocation on a different runtime", () => {
  const script = resolve("scripts/size-remeasure.mjs");
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `Object.defineProperty(process.versions, "node", { value: "24.0.0" });
     process.argv = [process.execPath, ${JSON.stringify(script)}, "--write"];
     await import(${JSON.stringify(pathToFileURL(script).href)});`,
    ],
    { encoding: "utf8" },
  );
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain(
    "npx --yes -p node@22 node scripts/size-remeasure.mjs --write",
  );
});

const temporaryRoots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of temporaryRoots.splice(0))
    rmSync(root, { recursive: true });
});

function fixtureMeasurement(
  size = 2001,
  exitCode = size > 2000 ? 1 : 0,
  output: unknown = [measurement("entry", size, 2000)],
) {
  const root = mkdtempSync(join(tmpdir(), "waypoint-remeasure-"));
  temporaryRoots.push(root);
  mkdirSync(join(root, "dist"));
  mkdirSync(join(root, "node_modules/size-limit"), { recursive: true });
  writeFileSync(join(root, "dist/index.js"), "export {};");
  writeFileSync(join(root, "dist/metafile-esm.json"), "{}");
  writeFileSync(
    join(root, ".size-limit.cjs"),
    'module.exports = [{ name: "entry", limit: "2.0 KB" }];\n',
  );
  writeFileSync(
    join(root, "node_modules/size-limit/bin.js"),
    `
    if (process.argv[2] !== "--config" || process.argv[4] !== "--json") process.exit(3);
    console.log(${JSON.stringify(JSON.stringify(output))});
    process.exit(${exitCode});
  `,
  );
  return root;
}

it.each([1900, 2000, 2001])(
  "dry run preserves the config and reports whether %i B exceeds its original cap",
  (size) => {
    const root = fixtureMeasurement(size);
    const original = readFileSync(join(root, ".size-limit.cjs"), "utf8");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(runRemeasure(root)).toBe(size > 2000 ? 1 : 0);
    expect(readFileSync(join(root, ".size-limit.cjs"), "utf8")).toBe(original);
    expect(log.mock.calls.flat().join("\n")).toContain(
      `entry | 2000 | ${size} | ${roundLimit(size)} | ${size > 2000 ? "YES" : "no"}`,
    );
  },
);

it("writes increases, prints the diff and flags equivalent copied numbers without editing docs", () => {
  const root = fixtureMeasurement();
  const readme = "# Budgets\nThe aggregate cap is 2 KB.\n";
  writeFileSync(join(root, "README.md"), readme);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  expect(runRemeasure(root, true)).toBe(1);
  expect(readFileSync(join(root, ".size-limit.cjs"), "utf8")).toContain(
    'limit: "2.2 KB"',
  );
  expect(readFileSync(join(root, "README.md"), "utf8")).toBe(readme);
  const output = log.mock.calls.flat().join("\n");
  expect(output).toContain("--- a/.size-limit.cjs\n+++ b/.size-limit.cjs");
  expect(output).toContain('limit: "2.0 KB"');
  expect(output).toContain('limit: "2.2 KB"');
  expect(output).toContain("Review README.md:2 (entry)");
  expect(output).toContain("exit status uses the original limits");
});

it("write mode leaves a sufficient limit untouched", () => {
  const root = fixtureMeasurement(1900);
  const original = readFileSync(join(root, ".size-limit.cjs"), "utf8");
  vi.spyOn(console, "log").mockImplementation(() => {});
  expect(runRemeasure(root, true)).toBe(0);
  expect(readFileSync(join(root, ".size-limit.cjs"), "utf8")).toBe(original);
});

it.each([
  [1, { error: "bundle missing" }],
  [0, []],
  [0, [measurement("entry", 2001, 2000)]],
  [1, [measurement("entry", 1900, 2000)]],
  [3, [measurement("entry", 2001, 2000)]],
])(
  "measurement failure or inconsistent exit %i cannot write config",
  (exitCode, output) => {
    const root = fixtureMeasurement(2001, exitCode as number, output);
    const original = readFileSync(join(root, ".size-limit.cjs"), "utf8");
    expect(() => runRemeasure(root, true)).toThrow();
    expect(readFileSync(join(root, ".size-limit.cjs"), "utf8")).toBe(original);
  },
);

it("preserves the size-limit error so a failed measurement can be diagnosed", () => {
  const root = fixtureMeasurement(2001, 1, {
    error: "Could not resolve the built entry",
  });
  expect(() => runRemeasure(root, true)).toThrow(
    "size-limit failed: Could not resolve the built entry",
  );
});

it("missing build outputs produce an actionable error before measuring", () => {
  const root = fixtureMeasurement();
  rmSync(join(root, "dist/metafile-esm.json"));
  expect(() => runRemeasure(root)).toThrow("Run npm run build");
});
