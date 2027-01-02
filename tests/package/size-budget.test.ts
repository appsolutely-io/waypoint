import { expect, it } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import {
  CHILD_TIMEOUT_SIGNAL,
  childProcessDiagnostics,
} from "../support/child-process";

// Bound synchronous children because they block Vitest's timeout timer.
const SIZE_CHILD_TIMEOUT_MS = 10000;
// Allow two child budgets plus fixture work while other suites share the CPU.
const SIZE_TEST_TIMEOUT_MS = 30000;

const { checkSizeRuntime } = createRequire(import.meta.url)(
  "../../scripts/size-runtime.cjs",
) as { checkSizeRuntime(nodeVersion: string, command?: string): void };

type SizeBudget = {
  name: string;
  limit: string;
  path: string;
  gzip: boolean;
  brotli: boolean;
  ignore?: string[];
};

function loadSizeConfig(nodeVersion: string): SizeBudget[] {
  const file = resolve(".size-limit.cjs");
  const module = { exports: [] as SizeBudget[] };
  runInNewContext(readFileSync(file, "utf8"), {
    process: { versions: { node: nodeVersion } },
    require: (specifier: string) => {
      expect(specifier).toBe("./scripts/size-budgets.cjs");
      return {
        withSharedChunks: (
          budgets: SizeBudget[],
          {
            shared,
          }: { shared: (Omit<SizeBudget, "path"> & { source: string })[] },
        ) => [
          ...budgets,
          ...shared.map(({ source, ...budget }) => ({
            ...budget,
            path: source,
          })),
        ],
      };
    },
    module,
  });
  return module.exports;
}

it("the size configuration can be loaded under Node 26", () => {
  expect(() => loadSizeConfig("26.13.1")).not.toThrow();
});

it.each(["20.19.5", "24.0.0", "26.13.1"])(
  "size measurements reject Node %s with instructions to use the CI runtime",
  (nodeVersion) => {
    expect(() => checkSizeRuntime(nodeVersion)).toThrow(
      `Size measurements require Node.js 22 to match CI; found ${nodeVersion}. Switch to Node.js 22 and rerun npm run size.`,
    );
  },
);

it("runtime errors name the command the caller needs to rerun", () => {
  expect(() => checkSizeRuntime("24.0.0", "npm run size:remeasure")).toThrow(
    "Size measurements require Node.js 22 to match CI; found 24.0.0. Switch to Node.js 22 and rerun npm run size:remeasure.",
  );
});

it.each(["22.0.0", "22.12.0"])(
  "size measurements accept Node %s",
  (nodeVersion) => {
    expect(() => checkSizeRuntime(nodeVersion)).not.toThrow();
  },
);

it.each([
  ["react", "65900 B"],
  ["antd skin", "3950 B"],
  ["testing", "109200 B"],
  ["lazy value formatting", "450 B"],
  ["lazy guarded submit", "500 B"],
])("keeps the measured %s reference limit in exact bytes", (name, limit) => {
  expect(
    loadSizeConfig("22.24.0").find((budget) => budget.name === name)?.limit,
  ).toBe(limit);
  const row = readFileSync("docs/plan-protocol.md", "utf8")
    .split("\n")
    .map((line) => line.split("|").map((cell) => cell.trim()))
    .find(([start, entry]) => start === "" && entry === name);
  expect(row?.[2]).toBe(limit);
});

it.each(["core with lazy recovery", "lazy intent client"])(
  "the production %s budget refuses an oversized reachable recovery payload",
  (name) => {
    const budgets = loadSizeConfig(process.versions.node);
    const budget = budgets.find((check) => check.name === name)!;
    const root = mkdtempSync(resolve(tmpdir(), "waypoint-production-size-"));
    const run = () =>
      spawnSync(
        process.execPath,
        [
          resolve("node_modules/size-limit/bin.js"),
          "--config",
          resolve(root, ".size-limit.cjs"),
          "--json",
        ],
        {
          encoding: "utf8",
          timeout: SIZE_CHILD_TIMEOUT_MS,
          killSignal: CHILD_TIMEOUT_SIGNAL,
        },
      );
    try {
      writeFileSync(
        `${root}/.size-limit.cjs`,
        `module.exports = ${JSON.stringify([{ ...budget, path: "index.js" }])};\n`,
      );
      writeFileSync(
        `${root}/index.js`,
        'export const open=()=>import("./frame-decoder.js");',
      );
      writeFileSync(`${root}/frame-decoder.js`, 'export const value="small";');
      const small = run();
      expect(
        small.status,
        childProcessDiagnostics(small, SIZE_CHILD_TIMEOUT_MS),
      ).toBe(0);
      writeFileSync(
        `${root}/frame-decoder.js`,
        // Random hex compresses to more bytes than it encodes, so as many
        // random bytes as the budget allows is always over it.
        `export const value=${JSON.stringify(randomBytes(Number.parseFloat(budget.limit) * 1000).toString("hex"))};`,
      );
      const oversized = run();
      expect(
        oversized.status,
        childProcessDiagnostics(oversized, SIZE_CHILD_TIMEOUT_MS),
      ).toBe(1);
      const checks = JSON.parse(oversized.stdout) as {
        name: string;
        passed: boolean;
        size: number;
        sizeLimit: number;
      }[];
      expect(checks).toHaveLength(1);
      expect(checks[0]).toMatchObject({
        name,
        passed: false,
        sizeLimit: Number.parseFloat(budget.limit) * 1000,
      });
      expect(checks[0]!.size).toBeGreaterThan(checks[0]!.sizeLimit);
    } finally {
      rmSync(root, { recursive: true });
    }
  },
  SIZE_TEST_TIMEOUT_MS,
);

// A fixture build: an entry, a lazy chunk it imports dynamically, and a
// chunk only the lazy chunk imports, with the metafile the build writes.
// Its paths are relative to its root, as the real ones are to the config.
function fixtureBuild(sharedCode = 'export const t="messages";') {
  mkdirSync(".api-temp", { recursive: true });
  const root = mkdtempSync(".api-temp/shared-chunks-");
  mkdirSync(`${root}/dist`);
  writeFileSync(
    `${root}/dist/index.js`,
    'export const open=()=>import("./lazy-A.js");',
  );
  writeFileSync(
    `${root}/dist/lazy-A.js`,
    'import{t}from"./chunk-B.js";export default t;',
  );
  writeFileSync(`${root}/dist/chunk-B.js`, sharedCode);
  const output = (
    imports: { path: string; kind: string }[],
    inputs: string[],
  ) => ({
    imports,
    inputs: Object.fromEntries(inputs.map((input) => [input, {}])),
  });
  writeFileSync(
    `${root}/dist/metafile-esm.json`,
    JSON.stringify({
      outputs: {
        "dist/index.js": output(
          [{ path: "dist/lazy-A.js", kind: "dynamic-import" }],
          ["src/index.ts"],
        ),
        "dist/lazy-A.js": output(
          [{ path: "dist/chunk-B.js", kind: "import-statement" }],
          ["src/lazy.ts"],
        ),
        "dist/chunk-B.js": output([], ["src/messages.ts"]),
        "dist/index.cjs": output([], ["src/index.ts"]),
      },
    }),
  );
  const budgets = [
    {
      name: "entry",
      path: "dist/index.js",
      limit: "1 KB",
      gzip: true,
      ignore: ["./lazy-*"],
    },
    {
      name: "lazy",
      path: "dist/lazy-*.js",
      limit: "1 KB",
      gzip: true,
      ignore: ["./chunk-*"],
    },
  ];
  const shared = [
    {
      name: "lazy messages",
      source: "src/messages.ts",
      limit: "1 KB",
      gzip: true,
    },
  ];
  return { root, budgets, shared, options: { root, dist: "dist", shared } };
}
const { withSharedChunks } = createRequire(import.meta.url)(
  "../../scripts/size-budgets.cjs",
) as {
  withSharedChunks(
    budgets: { name: string; path: string; ignore?: string[] }[],
    options: { root: string; dist: string; shared: object[] },
  ): { name: string; path: string }[];
};

it("each shared lazy chunk gets its own budget, found by the module it holds", () => {
  const { root, budgets, options } = fixtureBuild();
  try {
    const all = withSharedChunks(budgets, options);
    expect(all.map((budget) => [budget.name, budget.path])).toEqual([
      ["entry", "dist/index.js"],
      ["lazy", "dist/lazy-*.js"],
      ["lazy messages", "dist/chunk-B.js"],
    ]);
  } finally {
    rmSync(root, { recursive: true });
  }
});

it("a build with a chunk no budget measures is refused", () => {
  const { root, budgets, options } = fixtureBuild();
  try {
    expect(() => withSharedChunks(budgets, { ...options, shared: [] })).toThrow(
      "No size budget measures chunk-B.js",
    );
    // A lazy chunk without a budget of its own is refused the same way.
    expect(() =>
      withSharedChunks(budgets.slice(0, 1), { ...options, shared: [] }),
    ).toThrow("No size budget measures lazy-A.js, chunk-B.js");
  } finally {
    rmSync(root, { recursive: true });
  }
});

it("a shared budget whose module is not in exactly one chunk is refused", () => {
  const { root, budgets, shared, options } = fixtureBuild();
  try {
    expect(() =>
      withSharedChunks(budgets, {
        ...options,
        shared: [{ ...shared[0], source: "src/moved.ts" }],
      }),
    ).toThrow("lazy messages: src/moved.ts is in 0 outputs, not one");
  } finally {
    rmSync(root, { recursive: true });
  }
});

it("a build without its metafile is refused; no build at all is not", () => {
  const { root, budgets, options } = fixtureBuild();
  try {
    rmSync(`${root}/dist/metafile-esm.json`);
    expect(() => withSharedChunks(budgets, options)).toThrow(
      "metafile-esm.json is missing",
    );
    expect(withSharedChunks(budgets, { ...options, dist: "none" })).toBe(
      budgets,
    );
  } finally {
    rmSync(root, { recursive: true });
  }
});

it(
  "the production size budget refuses an oversized shared lazy chunk",
  () => {
    const { root, budgets, shared } = fixtureBuild(
      `export const t=${JSON.stringify(randomBytes(4000).toString("hex"))};`,
    );
    try {
      writeFileSync(
        `${root}/.size-limit.cjs`,
        `const { withSharedChunks } = require(${JSON.stringify(
          resolve("scripts/size-budgets.cjs"),
        )});\nmodule.exports = withSharedChunks(${JSON.stringify(
          budgets,
        )}, { root: __dirname, dist: "dist", shared: ${JSON.stringify(shared)} });\n`,
      );
      const run = spawnSync(
        process.execPath,
        [
          resolve("node_modules/size-limit/bin.js"),
          "--config",
          resolve(root, ".size-limit.cjs"),
          "--json",
        ],
        {
          encoding: "utf8",
          timeout: SIZE_CHILD_TIMEOUT_MS,
          killSignal: CHILD_TIMEOUT_SIGNAL,
        },
      );
      expect(
        run.status,
        childProcessDiagnostics(run, SIZE_CHILD_TIMEOUT_MS),
      ).toBe(1);
      const checks = JSON.parse(run.stdout) as {
        name: string;
        passed: boolean;
        size: number;
      }[];
      expect(checks.map((check) => [check.name, check.passed])).toEqual([
        ["entry", true],
        ["lazy", true],
        ["lazy messages", false],
      ]);
      // Each check measured its own file.
      for (const check of checks) expect(check.size).toBeGreaterThan(0);
    } finally {
      rmSync(root, { recursive: true });
    }
  },
  SIZE_TEST_TIMEOUT_MS,
);
