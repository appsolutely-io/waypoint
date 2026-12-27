import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import manifest from "../package.json";

function unwrap(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
  )
    node = node.expression;
  return node;
}

function cycles(files: ReadonlyMap<string, string>): string[][] {
  const edges = new Map<string, string[]>();
  const loads: [string, string][] = [];
  const target = (file: string, specifier: string): string | undefined => {
    if (specifier === "module" || specifier === "node:module")
      throw new Error(`Node module loader reference is not supported: ${file}`);
    if (
      specifier === manifest.name ||
      specifier.startsWith(`${manifest.name}/`)
    )
      throw new Error(
        `Package self-import is not supported: ${file}: ${specifier}`,
      );
    if (!specifier.startsWith(".")) return;
    const base = normalize(join(dirname(file), specifier)).replace(
      /\.jsx?$/,
      "",
    );
    const found = [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      join(base, "index.ts"),
    ].find((candidate) => files.has(candidate));
    if (!found)
      throw new Error(`Unresolved source import: ${file}: ${specifier}`);
    return found;
  };
  for (const [file, text] of files) {
    const imports: string[] = [];
    edges.set(file, imports);
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    const visit = (node: ts.Node): void => {
      if (
        ts.isPartOfTypeNode(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node)
      )
        return;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const specifier = node.moduleSpecifier;
        const clause = ts.isImportDeclaration(node)
          ? node.importClause
          : undefined;
        const bindings = clause?.namedBindings;
        const exported = ts.isExportDeclaration(node)
          ? node.exportClause
          : undefined;
        const typeOnly =
          clause?.isTypeOnly ||
          (ts.isExportDeclaration(node) && node.isTypeOnly) ||
          (!clause?.name &&
            bindings &&
            ts.isNamedImports(bindings) &&
            bindings.elements.length > 0 &&
            bindings.elements.every((entry) => entry.isTypeOnly)) ||
          (exported &&
            ts.isNamedExports(exported) &&
            exported.elements.length > 0 &&
            exported.elements.every((entry) => entry.isTypeOnly));
        if (!typeOnly && specifier && ts.isStringLiteral(specifier)) {
          const resolved = target(file, specifier.text);
          if (resolved) imports.push(resolved);
        }
      }
      if (
        ts.isImportEqualsDeclaration(node) &&
        !node.isTypeOnly &&
        ts.isExternalModuleReference(node.moduleReference)
      ) {
        const specifier = node.moduleReference.expression;
        if (specifier && ts.isStringLiteralLike(specifier)) {
          const resolved = target(file, specifier.text);
          if (resolved) imports.push(resolved);
        }
      }
      if (
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)
      ) {
        const receiver = unwrap(node.expression);
        const key = ts.isElementAccessExpression(node)
          ? unwrap(node.argumentExpression)
          : undefined;
        const requires = ts.isPropertyAccessExpression(node)
          ? node.name.text === "require"
          : key && ts.isStringLiteralLike(key) && key.text === "require";
        if (ts.isIdentifier(receiver) && receiver.text === "module" && requires)
          throw new Error(`module.require is not supported: ${file}`);
      }
      const assignment =
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken;
      const binding = ts.isVariableDeclaration(node) || ts.isParameter(node);
      const pattern = binding
        ? node.name
        : assignment
          ? unwrap(node.left)
          : undefined;
      const initializer = binding
        ? node.initializer
        : assignment
          ? node.right
          : undefined;
      const from = initializer && unwrap(initializer);
      if (
        from &&
        ts.isIdentifier(from) &&
        from.text === "module" &&
        pattern &&
        (ts.isObjectBindingPattern(pattern) ||
          ts.isObjectLiteralExpression(pattern))
      ) {
        const members = ts.isObjectBindingPattern(pattern)
          ? pattern.elements
          : pattern.properties;
        for (const member of members) {
          const name = ts.isBindingElement(member)
            ? (member.propertyName ?? member.name)
            : "name" in member
              ? member.name
              : undefined;
          const key =
            name && ts.isComputedPropertyName(name)
              ? unwrap(name.expression)
              : name;
          if (
            key &&
            (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) &&
            key.text === "require"
          )
            throw new Error(`module.require is not supported: ${file}`);
        }
      }
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require"
      ) {
        const specifier = node.arguments[0];
        if (specifier && ts.isStringLiteralLike(specifier)) {
          const resolved = target(file, specifier.text);
          if (resolved) imports.push(resolved);
        } else throw new Error(`Non-literal require: ${file}`);
      }
      if (ts.isIdentifier(node) && node.text === "require") {
        const parent = node.parent;
        const exportedValue =
          ts.isExportSpecifier(parent) &&
          !parent.parent.parent.moduleSpecifier &&
          (parent.propertyName ?? parent.name) === node;
        const metadataName =
          !ts.isShorthandPropertyAssignment(parent) &&
          !exportedValue &&
          (("name" in parent && parent.name === node) ||
            ("propertyName" in parent && parent.propertyName === node));
        if (
          !metadataName &&
          !(ts.isCallExpression(parent) && parent.expression === node)
        )
          throw new Error(`Indirect require is not supported: ${file}`);
      }
      if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword
      ) {
        const specifier = node.arguments[0];
        if (specifier && ts.isStringLiteralLike(specifier)) {
          const resolved = target(file, specifier.text);
          if (resolved) loads.push([file, resolved]);
        } else throw new Error(`Non-literal dynamic import: ${file}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  const found: string[][] = [];
  for (const [loader, loaded] of loads) {
    const visited = new Set<string>([loaded]);
    const paths = [[loaded]];
    for (const path of paths) {
      const file = path[path.length - 1]!;
      if (file === loader) {
        found.push([loader, ...path]);
        break;
      }
      for (const next of edges.get(file) ?? []) {
        if (visited.has(next)) continue;
        visited.add(next);
        paths.push([...path, next]);
      }
    }
  }
  return found;
}

it("lazy modules cannot statically import their loaders", () => {
  const root = new URL("../src/", import.meta.url);
  const files = new Map(
    readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file))
      .map((file) => [file, readFileSync(new URL(file, root), "utf8")]),
  );
  expect(cycles(files)).toEqual([]);
});

it.each([
  'import { value } from "./client";',
  'import value from "./client";',
  'import * as value from "./client";',
  'import "./client";',
  'export { value } from "./client";',
  'export * from "./client";',
  'export * as value from "./client";',
  'import value = require("./client");',
  'const value = require("./client");',
  "const value = require(`./client`);",
  'import { value } from "./client.js";',
])("detects an indirect runtime cycle through %s", (edge) => {
  expect(
    cycles(
      new Map([
        ["core/client.ts", 'import("./lazy");'],
        ["core/lazy.ts", 'import { value } from "../shared";'],
        ["shared.ts", edge.replaceAll("./client", "./core/client")],
      ]),
    ),
  ).toEqual([
    ["core/client.ts", "core/lazy.ts", "shared.ts", "core/client.ts"],
  ]);
});

it.each([
  'import type { Value } from "./client";',
  'import { type Value } from "./client";',
  'export type { Value } from "./client";',
  'export { type Value } from "./client";',
  'import type Value = require("./client");',
  'import type * as M from "node:module";',
  'import type M from "module";',
  'import {type createRequire} from "node:module";',
  'export type {createRequire} from "node:module";',
  'export {type createRequire} from "module";',
  'export type * from "node:module";',
  'import type M = require("node:module");',
])("ignores erased dependencies: %s", (edge) => {
  expect(
    cycles(
      new Map([
        ["core/client.ts", 'import("./lazy");'],
        ["core/lazy.ts", edge],
      ]),
    ),
  ).toEqual([]);
});

it("reports the shortest React cycle once per loaded module", () => {
  expect(
    cycles(
      new Map([
        ["react/ui.tsx", 'import("./panel");'],
        [
          "react/panel.tsx",
          'import "./shared"; import { context } from "./ui";',
        ],
        ["react/shared.ts", 'export { context } from "./ui";'],
      ]),
    ),
  ).toEqual([["react/ui.tsx", "react/panel.tsx", "react/ui.tsx"]]);
});

it.each(
  ["module", "node:module"].flatMap((builtin) => [
    `import {default as M} from "${builtin}";`,
    `import M = require("${builtin}");`,
    `export {createRequire} from "${builtin}";`,
    `await import("${builtin}");`,
    `require("${builtin}");`,
    `export * from "${builtin}";`,
  ]),
)("refuses every runtime reference to the module builtin: %s", (text) => {
  expect(() => cycles(new Map([["core/client.ts", text]]))).toThrow(
    "Node module loader reference is not supported",
  );
});

it.each([
  '(module as any).require("./lazy");',
  '(module satisfies object).require("./lazy");',
  'module!.require("./lazy");',
  '(module).require("./lazy");',
  '((module as any)!.require)("./lazy");',
  "const load = module.require;",
  'module.require.call(module, "./lazy");',
  '(0, module.require)("./lazy");',
  "const {require: load} = module;",
  "function use({require: load} = module) {}",
  'const use = ({["require"]: load} = (module as any)) => {};',
  "function use({require} = module) {}",
  'const {["require"]: load} = (module as any);',
  "({require: load} = module);",
  'const load = module["require"];',
])("refuses module.require through expression wrappers: %s", (text) => {
  expect(() =>
    cycles(
      new Map([
        ["core/client.ts", text],
        ["core/lazy.ts", "export {};"],
      ]),
    ),
  ).toThrow("module.require is not supported");
});

it.each([
  "const options = {require: true};",
  "type Options = {require: boolean};",
  "const {require: enabled} = options;",
  "const {require} = options;",
  "function use({require: load} = options) {}",
  "const use = ({other: value} = module) => {};",
  'process.getBuiltinModule("module");',
  "interface Options { require(): boolean; }",
  "type Loader = typeof require;",
])("allows require names that do not read its runtime value: %s", (text) => {
  expect(cycles(new Map([["core/client.ts", text]]))).toEqual([]);
});

it.each([
  ["const options = {require};", "Indirect require is not supported"],
  ["import(specifier)", "Non-literal dynamic import"],
  ["require(specifier)", "Non-literal require"],
  ['module["require"]("./lazy")', "module.require is not supported"],
  [
    'const indirect = require; indirect("./lazy")',
    "Indirect require is not supported",
  ],
  [
    'import * as moduleApi from "node:module";',
    "Node module loader reference is not supported",
  ],
  [
    'import moduleApi from "node:module";',
    "Node module loader reference is not supported",
  ],
  [
    'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    "Node module loader reference is not supported",
  ],
  [
    'import { createRequire as localRequire } from "node:module";',
    "Node module loader reference is not supported",
  ],
  ['module.require("./lazy")', "module.require is not supported"],
  [
    `import { value } from "${manifest.name}";`,
    "Package self-import is not supported",
  ],
  [
    `import { value } from "${manifest.name}/react";`,
    "Package self-import is not supported",
  ],
])("refuses module loading the guard cannot resolve: %s", (text, message) => {
  expect(() =>
    cycles(
      new Map([
        ["core/client.ts", text],
        ["core/lazy.ts", "export {};"],
      ]),
    ),
  ).toThrow(message);
});
