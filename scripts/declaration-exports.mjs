import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";

export function valueExportNames(checker, source) {
  const module = checker.getSymbolAtLocation(source);
  assert.ok(module, `Missing declaration module: ${source.fileName}`);
  return checker
    .getExportsOfModule(module)
    .filter((symbol) => {
      const seen = new Set();
      for (
        let target = symbol;
        target && !seen.has(target);
        target = checker.getImmediateAliasedSymbol(target)
      ) {
        seen.add(target);
        if (target.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration))
          return false;
        if (!(target.flags & ts.SymbolFlags.Alias))
          return Boolean(target.flags & ts.SymbolFlags.Value);
      }
      return false;
    })
    .map((symbol) => symbol.name)
    .sort();
}

export function preserveTypeOnlyExports(entries, root = ".") {
  const program = ts.createProgram(
    Object.values(entries).map((file) => resolve(root, file)),
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.ReactJSX,
      skipLibCheck: true,
      noEmit: true,
      noLib: true,
      types: [],
    },
  );
  const checker = program.getTypeChecker();
  for (const format of ["esm", "cjs"]) {
    const metadata = JSON.parse(
      readFileSync(join(root, `dist/metafile-${format}.json`), "utf8"),
    );
    for (const [name, input] of Object.entries(entries)) {
      const source = program.getSourceFile(resolve(root, input));
      assert.ok(source, `Missing source entry: ${input}`);
      const module = checker.getSymbolAtLocation(source);
      assert.ok(module, `Missing source module: ${input}`);
      const sourceValues = new Set(valueExportNames(checker, source));
      const erased = new Set();
      for (const statement of source.statements) {
        if (!ts.isExportDeclaration(statement)) continue;
        if (statement.isTypeOnly) {
          if (
            statement.exportClause &&
            ts.isNamedExports(statement.exportClause)
          ) {
            for (const item of statement.exportClause.elements)
              erased.add(item.name.text);
          } else if (statement.moduleSpecifier) {
            const target = checker.getSymbolAtLocation(
              statement.moduleSpecifier,
            );
            assert.ok(target, `Unresolved type-only export: ${input}`);
            for (const symbol of checker.getExportsOfModule(target))
              erased.add(symbol.name);
          }
        } else if (
          statement.exportClause &&
          ts.isNamedExports(statement.exportClause)
        ) {
          for (const item of statement.exportClause.elements) {
            if (item.isTypeOnly) erased.add(item.name.text);
          }
        }
      }
      for (const symbol of checker.getExportsOfModule(module)) {
        if (
          symbol.declarations?.some(
            (declaration) =>
              declaration.getSourceFile() === source &&
              !ts.isTypeOnlyImportOrExportDeclaration(declaration),
          )
        )
          erased.delete(symbol.name);
      }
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
          assert.ok(
            !sourceValues.has(exported) || erased.has(exported),
            `Source value export missing at runtime: ${input}: ${exported}`,
          );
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
