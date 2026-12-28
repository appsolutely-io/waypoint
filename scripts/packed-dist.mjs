import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { isBuiltin } from "node:module";
import ts from "typescript";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const hash = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
const files = (dir) =>
  readdirSync(dir, { recursive: true })
    .map(String)
    .filter((file) => statSync(join(dir, file)).isFile())
    .map((file) => file.split("\\").join("/"));

/**
 * Checks an installed package's dist against what `npm pack` packed (its
 * file paths, relative to the package root): no build metafile is packed,
 * every packed dist file is installed byte for byte as built, and the
 * installed dist holds nothing else.
 */
export function checkPackedDist(packedPaths, sourceRoot, installedRoot) {
  const packed = packedPaths.filter((path) => path.startsWith("dist/")).sort();
  assert.ok(packed.length > 0, "the pack has no dist files");
  assert.deepEqual(
    packed.filter((path) => /(^|\/)metafile-[^/]*\.json$/.test(path)),
    [],
    "a build metafile is packed",
  );
  for (const path of packed)
    assert.equal(
      hash(join(installedRoot, path)),
      hash(join(sourceRoot, path)),
      `${path} differs from the build`,
    );
  assert.deepEqual(
    files(join(installedRoot, "dist"))
      .map((file) => `dist/${file}`)
      .sort(),
    packed,
    "the installed dist differs from the pack",
  );
}

export function codeExports(manifest) {
  const entries = Object.entries(manifest.exports ?? {}).flatMap(
    ([entry, conditions]) => {
      const message = `Code export ${entry} must declare import and require type conditions`;
      if (typeof conditions === "string") {
        assert.match(conditions, /\.(?:css|json)$/, message);
        return [];
      }
      assert.ok(conditions && typeof conditions === "object", message);
      for (const condition of Object.keys(conditions))
        assert.ok(
          condition === "import" || condition === "require",
          `Code export ${entry} has unsupported condition ${condition}; only import and require are supported`,
        );
      for (const format of ["import", "require"]) {
        assert.equal(typeof conditions[format]?.types, "string", message);
        assert.equal(typeof conditions[format]?.default, "string", message);
        const keys = Object.keys(conditions[format]);
        for (const key of keys)
          assert.ok(
            key === "types" || key === "default",
            `Code export ${entry} ${format} has unsupported condition ${key}; only types and default are supported`,
          );
        assert.equal(
          keys[0],
          "types",
          `Code export ${entry} ${format} condition ${keys[0]} precedes types; types must come first`,
        );
      }
      return [
        {
          entry,
          specifier: manifest.name + (entry === "." ? "" : entry.slice(1)),
          conditions,
        },
      ];
    },
  );
  assert.ok(entries.length > 0, "No code exports selected");
  return entries;
}

const unwrap = (node) => {
  while (node && ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};
const loaderShape = (node, bindings = new Map(), depth = 0) => {
  node = unwrap(node);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    bindings = new Map(bindings);
    depth++;
    node.parameters.forEach((parameter, index) => {
      if (ts.isIdentifier(parameter.name))
        bindings.set(parameter.name.text, `${depth}:${index}`);
    });
  }
  const children = [];
  ts.forEachChild(node, (child) => {
    children.push(loaderShape(child, bindings, depth));
  });
  return [
    node.kind,
    ts.isIdentifier(node)
      ? (bindings.get(node.text) ?? node.text)
      : children.length
        ? null
        : (node.text ?? node.getText()),
    children,
  ];
};
const shimTemplate = `(x => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {get: (a, b) => (typeof require !== "undefined" ? require : a)[b]}) : x)(function(x) {if (typeof require !== "undefined") return require.apply(this, arguments); throw Error('Dynamic require of "' + x + '" is not supported');});`;
const shimShapes = new Set(
  [shimTemplate, shimTemplate.replaceAll('!== "undefined"', '< "u"')].map(
    (code) =>
      JSON.stringify(
        loaderShape(
          ts.createSourceFile("shim.js", code, ts.ScriptTarget.Latest, true)
            .statements[0].expression,
        ),
      ),
  ),
);

export function checkPackedImports(root, packedPaths) {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);
  const available = new Set(packedPaths);
  const modules = new Map();
  const issues = new Set();
  const relative = (specifier) => /^\.\.?(?:\/|$)/.test(specifier);
  const declaration = (file) => /\.d\.[cm]?ts$/.test(file);
  const resolveRelative = (file, specifier) => {
    const base = posix.normalize(
      posix.join(posix.dirname(file), specifier.split(/[?#]/)[0]),
    );
    const typed = base
      .replace(/\.cjs$/, ".d.cts")
      .replace(/\.mjs$/, ".d.mts")
      .replace(/\.js$/, ".d.ts");
    return [
      ...(declaration(file) ? [typed] : []),
      base,
      ...[
        ".js",
        ".cjs",
        ".mjs",
        ".mts",
        ".d.mts",
        ".d.ts",
        ".d.cts",
        "/index.js",
        "/index.cjs",
        "/index.mjs",
        "/index.mts",
        "/index.d.mts",
        "/index.d.ts",
        "/index.d.cts",
      ].map((ext) => base + ext),
    ].find((name) => available.has(name));
  };
  for (const file of packedPaths.filter((file) =>
    /\.(?:[cm]?js|mts|d\.[cm]?ts)$/.test(file),
  )) {
    const source = ts.createSourceFile(
      file,
      readFileSync(join(root, file), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const specifiers = new Set(
      source.typeReferenceDirectives.map((ref) => ref.fileName),
    );
    for (const ref of source.referencedFiles)
      specifiers.add(
        relative(ref.fileName) ? ref.fileName : `./${ref.fileName}`,
      );
    const shims = new Set();
    const loaders = new Set(["require"]);
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const node of statement.declarationList.declarations) {
        const initializer = node.initializer && unwrap(node.initializer);
        if (
          ts.isIdentifier(node.name) &&
          initializer &&
          ts.isCallExpression(initializer) &&
          ts.isArrowFunction(unwrap(initializer.expression)) &&
          shimShapes.has(JSON.stringify(loaderShape(initializer)))
        ) {
          shims.add(node);
          loaders.add(node.name.text);
        }
      }
    }
    const directLoaderCall = (node) => {
      let expression = node;
      while (
        expression.parent &&
        ts.isParenthesizedExpression(expression.parent)
      )
        expression = expression.parent;
      const parent = expression.parent;
      return (
        parent &&
        ts.isCallExpression(parent) &&
        parent.expression === expression &&
        parent.arguments.length === 1 &&
        ts.isStringLiteralLike(unwrap(parent.arguments[0]))
      );
    };
    const literal = (node, kind) => {
      node = unwrap(node);
      if (node && ts.isStringLiteralLike(node)) specifiers.add(node.text);
      else issues.add(`${file}: non-literal module specifier in ${kind}`);
    };
    const visit = (node) => {
      if (shims.has(node)) return;
      if (ts.isIdentifier(node) && node.text === "createRequire")
        issues.add(`${file}: unsupported module loader createRequire`);
      if (
        ts.isPropertyAccessExpression(node) &&
        ts.isMetaProperty(unwrap(node.expression)) &&
        unwrap(node.expression).keywordToken === ts.SyntaxKind.ImportKeyword &&
        node.name.text === "resolve"
      )
        issues.add(`${file}: unsupported module loader import.meta.resolve`);
      if (ts.isIdentifier(node) && loaders.has(node.text)) {
        const parent = node.parent;
        const metadata =
          (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          ("name" in parent &&
            parent.name === node &&
            !ts.isShorthandPropertyAssignment(parent)) ||
          (ts.isBindingElement(parent) && parent.propertyName === node);
        if (!metadata && !directLoaderCall(node))
          issues.add(
            `${file}: unsupported module loader ${node.text}; expected a direct call with one literal`,
          );
      }
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier
      )
        literal(node.moduleSpecifier, "import/export");
      if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference)
      )
        literal(node.moduleReference.expression, "import equals");
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
        literal(node.argument.literal, "import type");
      if (ts.isCallExpression(node)) {
        const callee = unwrap(node.expression);
        const requireCall = ts.isIdentifier(callee) && loaders.has(callee.text);
        const access =
          ts.isPropertyAccessExpression(callee) ||
          ts.isElementAccessExpression(callee);
        const receiver = access && unwrap(callee.expression);
        const key = ts.isElementAccessExpression(callee)
          ? unwrap(callee.argumentExpression)
          : undefined;
        const requires = ts.isPropertyAccessExpression(callee)
          ? callee.name.text === "require"
          : key && ts.isStringLiteralLike(key) && key.text === "require";
        const moduleRequire =
          receiver &&
          ts.isIdentifier(receiver) &&
          receiver.text === "module" &&
          requires;
        if (
          callee.kind === ts.SyntaxKind.ImportKeyword ||
          requireCall ||
          moduleRequire
        )
          literal(node.arguments[0], "import/require");
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    modules.set(file, specifiers);
  }
  if (!modules.size) issues.add("No packed modules selected");
  const packedTarget = (label, target) => {
    const file = target.replace(/^\.\//, "");
    if (!available.has(file))
      issues.add(`${label} target is not packed: ${file}`);
  };
  const entries = codeExports(manifest);
  for (const { entry, conditions } of entries)
    for (const format of ["import", "require"])
      for (const field of ["default", "types"])
        packedTarget(
          `Export ${entry} ${format}.${field}`,
          conditions[format][field],
        );
  for (const [entry, target] of Object.entries(manifest.exports ?? {}))
    if (typeof target === "string") packedTarget(`Export ${entry}`, target);
  const bins =
    typeof manifest.bin === "string"
      ? { [manifest.name]: manifest.bin }
      : (manifest.bin ?? {});
  for (const [name, target] of Object.entries(bins))
    packedTarget(`Bin ${name}`, target);
  const nodeRoots = [
    ...Object.values(bins),
    "examples/getting-started/start.mjs",
    "examples/getting-started/server.d.mts",
  ];
  const nodeEntries = new Set(
    nodeRoots.map((file) => file.replace(/^\.\//, "")),
  );
  const portableRoots = [];
  for (const { conditions } of entries)
    for (const condition of Object.values(conditions)) {
      const runtime = condition.default.replace(/^\.\//, "");
      const types = condition.types.replace(/^\.\//, "");
      if (nodeEntries.has(runtime)) nodeEntries.add(types);
      else portableRoots.push(runtime, types);
    }
  const reachable = (roots) => {
    const seen = new Set();
    const pending = [...roots];
    for (const file of pending) {
      if (seen.has(file)) continue;
      seen.add(file);
      for (const specifier of modules.get(file) ?? [])
        if (relative(specifier)) {
          const target = resolveRelative(file, specifier);
          if (target) pending.push(target);
        }
    }
    return seen;
  };
  const nodeFiles = reachable(nodeEntries);
  const portableFiles = reachable(portableRoots);
  for (const [file, specifiers] of modules)
    for (const specifier of specifiers) {
      if (relative(specifier)) {
        if (!resolveRelative(file, specifier))
          issues.add(`${file}: unresolved relative module ${specifier}`);
        continue;
      }
      if (
        isBuiltin(specifier) &&
        (specifier.startsWith("node:") ||
          !declared.has(specifier.split("/")[0]))
      ) {
        if (!nodeFiles.has(file) || portableFiles.has(file))
          issues.add(
            `${file}: Node builtin module outside Node entry ${specifier}`,
          );
        continue;
      }
      if (
        specifier === manifest.name ||
        specifier.startsWith(`${manifest.name}/`)
      )
        continue;
      const parts = specifier.split("/");
      const name = parts[0].startsWith("@")
        ? parts.slice(0, 2).join("/")
        : parts[0];
      const types = name.startsWith("@")
        ? `@types/${name.slice(1).replace("/", "__")}`
        : `@types/${name}`;
      if (!declared.has(name) && !(declaration(file) && declared.has(types)))
        issues.add(`${file}: undeclared module ${specifier}`);
    }
  if (issues.size)
    throw new Error(
      `Packed module contract failed:\n${[...issues].sort().join("\n")}`,
    );
}
