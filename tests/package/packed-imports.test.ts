import { expect, it } from "vitest";
import * as packed from "../../scripts/packed-dist.mjs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const shim =
  'var load=(e=>typeof require<"u"?require:typeof Proxy<"u"?new Proxy(e,{get:(r,o)=>(typeof require<"u"?require:r)[o]}):e)(function(e){if(typeof require<"u")return require.apply(this,arguments);throw Error(\'Dynamic require of "\'+e+\'" is not supported\')});';

const cases: {
  file: string;
  code: string;
  allowed: boolean;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  extra?: Record<string, string>;
  bin?: Record<string, string>;
  packedPaths?: string[];
  assets?: Record<string, string>;
  error?: string;
}[] = [
  ...["events", "events/subpath"].flatMap((name) => [
    {
      file: "dist/index.js",
      code: `import "${name}";`,
      allowed: true,
      dependencies: { events: "3" },
    },
    {
      file: "dist/index.cjs",
      code: `require("${name}");`,
      allowed: true,
      peerDependencies: { events: "3" },
    },
    {
      file: "dist/index.d.ts",
      code: `import type {X} from "${name}";`,
      allowed: true,
      dependencies: { events: "3" },
    },
  ]),
  {
    file: "dist/index.js",
    code: 'import "node:events";',
    allowed: false,
    dependencies: { events: "3" },
  },
  { file: "dist/index.js", code: 'import "events";', allowed: false },
  ...["mjs", "mts", "d.mts"].flatMap((ext) => [
    { file: `dist/extra.${ext}`, code: 'import "argparse";', allowed: false },
    {
      file: `dist/extra.${ext}`,
      code: 'import "argparse";',
      allowed: true,
      dependencies: { argparse: "1" },
    },
  ]),
  {
    file: "dist/extra.d.mts",
    code: 'import type {X} from "argparse";',
    allowed: true,
    dependencies: { "@types/argparse": "1" },
  },
  {
    file: "dist/extra.d.mts",
    code: 'export * from "./other.mjs";',
    allowed: true,
    extra: { "dist/other.d.mts": "export {};" },
  },
  { file: "dist/extra.mjs", code: 'import "./other.mjs";', allowed: false },
  {
    file: "dist/index.js",
    code: "export {};",
    allowed: false,
    packedPaths: [],
    error: "No packed modules selected",
  },
  ...["index.js", "index.cjs", "index.d.ts", "index.d.cts"].map((missing) => ({
    file: "dist/index.js",
    code: "export {};",
    allowed: false,
    packedPaths: ["index.js", "index.cjs", "index.d.ts", "index.d.cts"]
      .filter((name) => name !== missing)
      .map((name) => `dist/${name}`),
    error: `target is not packed: dist/${missing}`,
  })),
  {
    file: "dist/index.js",
    code: "export {};",
    allowed: false,
    bin: { tool: "./dist/missing.js" },
    error: "Bin tool target is not packed: dist/missing.js",
  },
  {
    file: "dist/index.js",
    code: "export {};",
    allowed: false,
    assets: { "./style.css": "./dist/style.css" },
    error: "Export ./style.css target is not packed: dist/style.css",
  },
  ...[
    'const load = require; load("argparse");',
    '(0, require)("argparse");',
    'require.resolve("argparse");',
    'require("argparse", "extra");',
    'import {createRequire as load} from "node:module";',
    "module.createRequire(import.meta.url);",
    'import.meta.resolve("argparse");',
  ].map((code) => ({
    file: "dist/cli.js",
    code,
    allowed: false,
    bin: { tool: "./dist/cli.js" },
    dependencies: { argparse: "1" },
  })),
  ...[false, true].flatMap((allowed) => [
    {
      file: "dist/index.js",
      code: `${shim} load("argparse");`,
      allowed,
      dependencies: allowed ? { argparse: "1" } : undefined,
    },
    {
      file: "dist/index.js",
      code: `${shim.replaceAll('<"u"', '!=="undefined"')} load("argparse");`,
      allowed,
      dependencies: allowed ? { argparse: "1" } : undefined,
    },
  ]),
  {
    file: "dist/index.js",
    code: `${shim.replace("return require.apply", "return other.apply")} load("argparse");`,
    allowed: false,
    dependencies: { argparse: "1" },
  },
  {
    file: "dist/index.js",
    code: `${shim} const indirect=load;`,
    allowed: false,
  },
  { file: "dist/index.js", code: 'import "classnames";', allowed: false },
  { file: "dist/index.cjs", code: 'require("argparse");', allowed: false },
  ...['(require)(("argparse"))', 'module[("require")]( ("argparse") )'].flatMap(
    (code) => [
      { file: "dist/index.cjs", code, allowed: false },
      {
        file: "dist/index.cjs",
        code,
        allowed: true,
        dependencies: { argparse: "1" },
      },
    ],
  ),
  ...[
    "(require)",
    'module["require"]',
    '((module)["require"])',
    "(module.require)",
    "module[`require`]",
  ].flatMap((callee) => [
    { file: "dist/index.cjs", code: `${callee}("argparse");`, allowed: false },
    {
      file: "dist/index.cjs",
      code: `${callee}("argparse");`,
      allowed: true,
      dependencies: { argparse: "1" },
    },
  ]),
  {
    file: "dist/index.d.ts",
    code: 'export type T=import("argparse").Value;',
    allowed: false,
  },
  {
    file: "dist/index.d.cts",
    code: 'import A = require("argparse");',
    allowed: false,
  },
  ...["argparse", "argparse/subpath"].flatMap((name) => [
    {
      file: "dist/index.js",
      code: `import "${name}";`,
      allowed: true,
      dependencies: { argparse: "1" },
    },
    {
      file: "dist/index.cjs",
      code: `require("${name}");`,
      allowed: true,
      dependencies: { argparse: "1" },
    },
    {
      file: "dist/index.d.ts",
      code: `export type T=import("${name}").Value;`,
      allowed: true,
      dependencies: { argparse: "1" },
    },
  ]),
  {
    file: "dist/index.js",
    code: 'export {x} from "react/jsx-runtime";',
    allowed: true,
    peerDependencies: { react: "19" },
  },
  {
    file: "dist/index.js",
    code: 'import "argparse";',
    allowed: false,
    dependencies: { "js-yaml": "4" },
  },
  {
    file: "dist/index.d.ts",
    code: 'import type {Value} from "argparse";',
    allowed: true,
    dependencies: { "@types/argparse": "1" },
  },
  {
    file: "dist/index.d.ts",
    code: '/// <reference types="argparse" />',
    allowed: true,
    peerDependencies: { "@types/argparse": "1" },
  },
  {
    file: "dist/index.js",
    code: 'import "argparse";',
    allowed: false,
    dependencies: { "@types/argparse": "1" },
  },
  {
    file: "dist/index.d.ts",
    code: 'import type {X} from "@scope/library/subpath";',
    allowed: true,
    dependencies: { "@types/scope__library": "1" },
  },
  { file: "dist/index.js", code: 'import "node:fs";', allowed: false },
  {
    file: "examples/getting-started/start.mjs",
    code: 'import "node:http"; import "./server.mjs";',
    extra: { "examples/getting-started/server.mjs": 'import "node:crypto";' },
    allowed: true,
  },
  {
    file: "examples/getting-started/server.d.mts",
    code: 'import type {IncomingMessage} from "node:http";',
    allowed: true,
  },
  {
    file: "dist/index.js",
    code: 'import "../examples/getting-started/server.mjs";',
    extra: {
      "examples/getting-started/start.mjs": 'import "./server.mjs";',
      "examples/getting-started/server.mjs": 'import "node:crypto";',
    },
    allowed: false,
    error: "Node builtin module outside Node entry node:crypto",
  },
  {
    file: "examples/other.mjs",
    code: 'import "node:fs";',
    allowed: false,
    error: "Node builtin module outside Node entry node:fs",
  },
  {
    file: "examples/getting-started/start.mjs",
    code: 'import "unlisted";',
    allowed: false,
    error: "undeclared module unlisted",
  },
  {
    file: "dist/cli.js",
    code: 'import "node:fs";',
    allowed: true,
    bin: { tool: "./dist/cli.js" },
  },
  {
    file: "dist/cli.js",
    code: 'import "./chunk.js";',
    allowed: true,
    bin: { tool: "./dist/cli.js" },
    extra: { "dist/chunk.js": 'import "node:fs";' },
  },
  {
    file: "dist/index.js",
    code: 'import "./chunk.js";',
    allowed: false,
    bin: { tool: "./dist/cli.js" },
    extra: {
      "dist/cli.js": 'import "./chunk.js";',
      "dist/chunk.js": 'import "node:fs";',
    },
  },
  { file: "dist/index.js", code: 'import "fixture/subpath";', allowed: true },
  {
    file: "dist/index.js",
    code: 'import "./chunk.js";',
    allowed: true,
    extra: { "dist/chunk.js": "export {};" },
  },
  { file: "dist/index.js", code: 'import "./missing.js";', allowed: false },
];
it.each([
  ...["default", "browser", "node", "types"].map((key) => ({
    format: "entry",
    key,
    defaultFirst: false,
    message: `Code export ./entry has unsupported condition ${key}; only import and require are supported`,
  })),
  ...["import", "require"].flatMap((format) => [
    ...["browser", "node"].map((key) => ({
      format,
      key,
      defaultFirst: false,
      message: `Code export ./entry ${format} has unsupported condition ${key}; only types and default are supported`,
    })),
    {
      format,
      key: "default",
      defaultFirst: true,
      message: `Code export ./entry ${format} condition default precedes types; types must come first`,
    },
  ]),
])(
  "rejects unsupported code export condition $format $key",
  ({ format, key, defaultFirst, message }) => {
    const valid = {
      import: { types: "./dist/index.d.ts", default: "./dist/index.js" },
      require: { types: "./dist/index.d.cts", default: "./dist/index.cjs" },
    };
    const branch = format === "require" ? valid.require : valid.import;
    const missing = "./dist/missing.js";
    const conditions =
      format === "entry"
        ? { ...valid, [key]: missing }
        : {
            ...valid,
            [format]: defaultFirst
              ? { default: branch.default, types: branch.types }
              : {
                  types: branch.types,
                  [key]: missing,
                  default: branch.default,
                },
          };
    expect(() =>
      packed.codeExports({
        name: "fixture",
        exports: { "./entry": conditions },
      }),
    ).toThrow(message);
  },
);

it.each(cases)(
  "checks packed specifiers: $file $code",
  ({
    file,
    code,
    allowed,
    dependencies,
    peerDependencies,
    extra,
    bin,
    packedPaths,
    assets,
    error,
  }) => {
    mkdirSync(".api-temp", { recursive: true });
    const root = mkdtempSync(".api-temp/packed-imports-");
    const files = {
      "dist/index.js": "export {};",
      "dist/index.cjs": "module.exports={};",
      "dist/index.d.ts": "export {};",
      "dist/index.d.cts": "export {};",
      ...extra,
      [file]: code,
    };
    try {
      mkdirSync(`${root}/dist`);
      mkdirSync(`${root}/node_modules/argparse`, { recursive: true });
      writeFileSync(
        `${root}/node_modules/argparse/index.js`,
        "module.exports={};",
      );
      writeFileSync(
        `${root}/package.json`,
        JSON.stringify({
          name: "fixture",
          dependencies,
          peerDependencies,
          devDependencies: { argparse: "1" },
          bin,
          exports: {
            ...assets,
            ".": {
              import: {
                types: "./dist/index.d.ts",
                default: "./dist/index.js",
              },
              require: {
                types: "./dist/index.d.cts",
                default: "./dist/index.cjs",
              },
            },
          },
        }),
      );
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(dirname(`${root}/${name}`), { recursive: true });
        writeFileSync(`${root}/${name}`, text);
      }
      const check = (): void =>
        packed.checkPackedImports(root, packedPaths ?? Object.keys(files));
      if (allowed) expect(check).not.toThrow();
      else expect(check).toThrow(error ?? /dist\/.*:.*(module|specifier)/);
    } finally {
      rmSync(root, { recursive: true });
    }
  },
);
