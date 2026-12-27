import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import manifest from "../package.json";

function cycles(files: ReadonlyMap<string, string>): string[][] {
  const edges = new Map<string, string[]>();
  const loads: [string, string][] = [];
  const target = (file: string, specifier: string): string | undefined => {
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
          const moduleBuiltin = ["node:module", "module"].includes(
            specifier.text,
          );
          if (
            moduleBuiltin &&
            (clause?.name || (bindings && ts.isNamespaceImport(bindings)))
          )
            throw new Error(
              `Module namespace/default import is not supported: ${file}`,
            );
          if (
            moduleBuiltin &&
            bindings &&
            ts.isNamedImports(bindings) &&
            bindings.elements.some(
              (entry) =>
                !entry.isTypeOnly &&
                (entry.propertyName ?? entry.name).text === "createRequire",
            )
          )
            throw new Error(`createRequire is not supported: ${file}`);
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
      if (ts.isCallExpression(node)) {
        const call = node.expression;
        if (
          (ts.isIdentifier(call) && call.text === "createRequire") ||
          (ts.isPropertyAccessExpression(call) &&
            call.name.text === "createRequire")
        )
          throw new Error(`createRequire is not supported: ${file}`);
        if (
          (ts.isPropertyAccessExpression(call) ||
            ts.isElementAccessExpression(call)) &&
          ts.isIdentifier(call.expression) &&
          call.expression.text === "module" &&
          (ts.isPropertyAccessExpression(call)
            ? call.name.text === "require"
            : ts.isStringLiteralLike(call.argumentExpression) &&
              call.argumentExpression.text === "require")
        )
          throw new Error(`module.require is not supported: ${file}`);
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
      if (
        ts.isIdentifier(node) &&
        node.text === "require" &&
        !(
          ts.isCallExpression(node.parent) && node.parent.expression === node
        ) &&
        !(
          ts.isPropertyAccessExpression(node.parent) &&
          node.parent.name === node
        ) &&
        !ts.isTypeQueryNode(node.parent)
      )
        throw new Error(`Indirect require is not supported: ${file}`);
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

it.each([
  ["import(specifier)", "Non-literal dynamic import"],
  ["require(specifier)", "Non-literal require"],
  ['module["require"]("./lazy")', "module.require is not supported"],
  [
    'const indirect = require; indirect("./lazy")',
    "Indirect require is not supported",
  ],
  [
    'import * as moduleApi from "node:module";',
    "Module namespace/default import is not supported",
  ],
  [
    'import moduleApi from "node:module";',
    "Module namespace/default import is not supported",
  ],
  [
    'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    "createRequire is not supported",
  ],
  [
    'import { createRequire as localRequire } from "node:module";',
    "createRequire is not supported",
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
