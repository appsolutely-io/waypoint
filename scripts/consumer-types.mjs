import assert from "node:assert/strict";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { valueExportNames } from "./declaration-exports.mjs";

const root = resolve(process.argv[2]);
const compiler = resolve(process.argv[3]);
const require = createRequire(import.meta.url);
const ts = require(resolve(dirname(compiler), "../lib/typescript.js"));
const manifestFile = resolve(process.argv[4]);
const packedRoot = realpathSync(dirname(manifestFile));
const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
const entries = Object.entries(manifest.exports ?? {}).flatMap(
  ([entry, conditions]) => {
    const message = `Code export ${entry} must declare import and require type conditions`;
    if (typeof conditions === "string") {
      assert.match(conditions, /\.(?:css|json)$/, message);
      return [];
    }
    assert.ok(conditions && typeof conditions === "object", message);
    for (const format of ["import", "require"]) {
      assert.equal(typeof conditions[format]?.types, "string", message);
      assert.equal(typeof conditions[format]?.default, "string", message);
    }
    return [
      {
        specifier: manifest.name + (entry === "." ? "" : entry.slice(1)),
        conditions,
      },
    ];
  },
);
assert.ok(entries.length > 0, "No code exports selected");
const reports = [];
for (const [extension, module, condition] of [
  ["cts", ts.ModuleKind.Node16, "require"],
  ["mts", ts.ModuleKind.NodeNext, "import"],
]) {
  const probe = join(root, `types-probe.${extension}`);
  writeFileSync(
    probe,
    entries
      .map(
        ({ specifier }, index) =>
          `import * as entry${index} from ${JSON.stringify(specifier)};\nvoid entry${index};`,
      )
      .join("\n"),
  );
  const options = {
    noEmit: true,
    strict: true,
    skipLibCheck: false,
    target: ts.ScriptTarget.ES2022,
    module,
    moduleResolution:
      module === ts.ModuleKind.Node16
        ? ts.ModuleResolutionKind.Node16
        : ts.ModuleResolutionKind.NodeNext,
    jsx: ts.JsxEmit.ReactJSX,
    types: [],
  };
  const compilerHost = ts.createCompilerHost(options, true);
  const declarationSources = new Map();
  const host = {
    ...compilerHost,
    getSourceFile(
      fileName,
      languageVersionOrOptions,
      onError,
      shouldCreateNewSourceFile,
    ) {
      const mode =
        typeof languageVersionOrOptions === "object"
          ? languageVersionOrOptions.impliedNodeFormat
          : undefined;
      const key = `${fileName}:${mode}`;
      if (declarationSources.has(key)) return declarationSources.get(key);
      const source = compilerHost.getSourceFile(
        fileName,
        languageVersionOrOptions,
        onError,
        shouldCreateNewSourceFile,
      );
      // Installed declarations stay immutable across consumer compiler modes.
      if (source?.isDeclarationFile) declarationSources.set(key, source);
      return source;
    },
  };
  const check = (file, compilerOptions, oldProgram) => {
    const program = ts.createProgram({
      rootNames: [file],
      options: compilerOptions,
      host,
      oldProgram,
    });
    const ownedSources = program.getSourceFiles().filter((source) => {
      const filename = realpathSync(source.fileName);
      return (
        filename === realpathSync(file) || filename.startsWith(packedRoot + sep)
      );
    });
    const own = [
      ...program.getOptionsDiagnostics(),
      ...program.getGlobalDiagnostics(),
      ...ownedSources.flatMap((source) => [
        ...program.getSyntacticDiagnostics(source),
        ...program.getSemanticDiagnostics(source),
      ]),
    ];
    if (own.length) {
      process.stderr.write(
        ts.formatDiagnosticsWithColorAndContext(own, {
          getCanonicalFileName: (name) => name,
          getCurrentDirectory: () => root,
          getNewLine: () => "\n",
        }),
      );
      throw new Error("Packed package declaration check failed");
    }
    return program;
  };
  let program = check(probe, options);
  const checker = program.getTypeChecker();
  const examples = [];
  for (const [index, { specifier, conditions }] of entries.entries()) {
    const declarationFile = realpathSync(
      resolve(packedRoot, conditions[condition].types),
    );
    const source = program
      .getSourceFiles()
      .find((file) => realpathSync(file.fileName) === declarationFile);
    assert.ok(source, `Missing checked declaration: ${specifier}`);
    const declared = valueExportNames(checker, source);
    const runtimeFile = resolve(packedRoot, conditions[condition].default);
    const loaded =
      condition === "import"
        ? await import(pathToFileURL(runtimeFile).href)
        : require(runtimeFile);
    const runtime = Object.keys(loaded)
      .filter((name) => name !== "__esModule")
      .sort();
    assert.deepEqual(
      declared,
      runtime,
      `Declaration/runtime value exports differ: ${specifier} (${condition})`,
    );
    reports.push({
      specifier,
      format: condition,
      declarationValues: declared,
      runtimeValues: runtime,
    });
    const symbols = checker.getExportsOfModule(
      checker.getSymbolAtLocation(source),
    );
    const targetOf = (symbol) =>
      symbol.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(symbol)
        : symbol;
    const example =
      symbols.find(
        (symbol) =>
          symbol.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration) &&
          targetOf(symbol).flags & ts.SymbolFlags.Value,
      ) ??
      symbols.find(
        (symbol) =>
          targetOf(symbol).flags & (ts.SymbolFlags.Type | ts.SymbolFlags.Value),
      );
    assert.ok(example, `No type-use example available: ${specifier}`);
    const use =
      targetOf(example).flags & ts.SymbolFlags.Type
        ? `Example${index}`
        : `typeof Example${index}`;
    examples.push(
      `import type { ${example.name} as Example${index} } from ${JSON.stringify(specifier)};\nexport type Kept${index} = ${use};`,
    );
  }
  const typeProbe = join(root, `types-only-probe.${extension}`);
  writeFileSync(typeProbe, examples.join("\n"));
  for (const verbatimModuleSyntax of [false, true])
    program = check(typeProbe, { ...options, verbatimModuleSyntax }, program);
}
console.log(
  "Third-party declaration diagnostics excluded; packed-package declarations are checked without skipLibCheck.",
);
writeFileSync(
  join(root, "declaration-runtime-names.json"),
  JSON.stringify(reports, null, 2) + "\n",
);
console.log(
  `${entries.length} code exports: CommonJS node16 and ESM types passed; value names match runtime; type-only uses passed with and without verbatimModuleSyntax`,
);
