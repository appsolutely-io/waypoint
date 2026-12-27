import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

export function valueExportNames(checker, source) {
  const module = checker.getSymbolAtLocation(source);
  assert.ok(module, `Missing declaration module: ${source.fileName}`);
  return checker
    .getPropertiesOfType(checker.getTypeOfSymbolAtLocation(module, source))
    .filter((symbol) => {
      const target =
        symbol.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(symbol)
          : symbol;
      return Boolean(target.declarations?.length);
    })
    .map((symbol) => symbol.name)
    .sort();
}

export function preserveTypeOnlyExports(entries, root = ".") {
  for (const format of ["esm", "cjs"]) {
    const metadata = JSON.parse(
      readFileSync(join(root, `dist/metafile-${format}.json`), "utf8"),
    );
    for (const name of Object.keys(entries)) {
      const extension = format === "esm" ? "js" : "cjs";
      const output = metadata.outputs[`dist/${name}.${extension}`];
      assert.ok(output, `Missing runtime metafile entry: ${name}`);
      const runtime = new Set(output.exports);
      const file = join(
        root,
        `dist/${name}.d.${format === "esm" ? "ts" : "cts"}`,
      );
      const text = readFileSync(file, "utf8");
      const declaration = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
      );
      const insertions = [];
      for (const statement of declaration.statements) {
        if (
          !ts.isExportDeclaration(statement) ||
          statement.isTypeOnly ||
          !statement.exportClause ||
          !ts.isNamedExports(statement.exportClause)
        )
          continue;
        for (const item of statement.exportClause.elements) {
          const exported = item.name.text;
          if (runtime.has(exported) || item.isTypeOnly) continue;
          insertions.push(item.getStart(declaration));
        }
      }
      let corrected = text;
      for (const index of insertions.sort((a, b) => b - a))
        corrected =
          corrected.slice(0, index) + "type " + corrected.slice(index);
      if (corrected !== text) writeFileSync(file, corrected);
    }
  }
}
