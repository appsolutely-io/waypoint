const { readFileSync, writeFileSync } = require("node:fs");
const { join, posix } = require("node:path");
const ts = require("typescript");

function findChunkImports(file, original, outputs) {
  const source = ts.createSourceFile(
    file,
    original,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  if (source.parseDiagnostics.length)
    throw new Error(`Invalid ESM output syntax: ${file}`);
  const removed = new Set();
  const retained = new Set();
  const ranges = [];
  for (const statement of source.statements) {
    if (
      (!ts.isImportDeclaration(statement) &&
        !ts.isExportDeclaration(statement)) ||
      !statement.moduleSpecifier ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    )
      continue;
    const specifier = statement.moduleSpecifier.text;
    if (!specifier.startsWith("./") && !specifier.startsWith("../")) continue;
    const target = posix.normalize(posix.join(posix.dirname(file), specifier));
    if (
      !Object.hasOwn(outputs, target) ||
      !/^chunk-[A-Z0-9]+\.js$/.test(posix.basename(target))
    )
      continue;
    if (ts.isImportDeclaration(statement) && !statement.importClause) {
      removed.add(target);
      ranges.push([statement.getStart(source), statement.end]);
    } else retained.add(target);
  }
  return { removed, retained, ranges };
}

function assertNoBareChunkImports(outputs, root = ".") {
  const files = Object.keys(outputs).filter(
    (file) =>
      file.endsWith(".js") &&
      findChunkImports(file, readFileSync(join(root, file), "utf8"), outputs)
        .ranges.length,
  );
  if (files.length)
    throw new Error(`Bare chunk imports remain: ${files.join(", ")}`);
}

function removeBareChunkImports(root = ".") {
  const metafile = join(root, "dist/metafile-esm.json");
  const metadata = JSON.parse(readFileSync(metafile, "utf8"));
  for (const [file, output] of Object.entries(metadata.outputs)) {
    if (!file.endsWith(".js")) continue;
    const original = readFileSync(join(root, file), "utf8");
    const { removed, retained, ranges } = findChunkImports(
      file,
      original,
      metadata.outputs,
    );
    if (!ranges.length) continue;
    let code = original;
    for (const [start, end] of ranges.reverse())
      code = code.slice(0, start) + code.slice(end);
    writeFileSync(join(root, file), code);
    output.bytes = Buffer.byteLength(code);
    output.imports = output.imports.filter(
      (imported) =>
        imported.external ||
        imported.kind !== "import-statement" ||
        !removed.has(imported.path) ||
        retained.has(imported.path),
    );
  }
  // Keep every output so the size coverage check still catches orphan chunks.
  writeFileSync(metafile, JSON.stringify(metadata));
}

module.exports = { removeBareChunkImports, assertNoBareChunkImports };
