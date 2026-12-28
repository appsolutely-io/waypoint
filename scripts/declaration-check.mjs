import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";

export function createDeclarationChecker(ts, options, packedRoot) {
  const packed = realpathSync(packedRoot);
  const compilerHost = ts.createCompilerHost(options, true);
  const sources = new Map();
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
      if (sources.has(key)) return sources.get(key);
      const source = compilerHost.getSourceFile(
        fileName,
        languageVersionOrOptions,
        onError,
        shouldCreateNewSourceFile,
      );
      if (source) sources.set(key, source);
      return source;
    },
  };
  let previous;
  return (
    rootNames,
    compilerOptions = options,
    changedFiles = [],
    includeDeclarations = true,
  ) => {
    const changed = new Set(changedFiles.map((name) => resolve(name)));
    for (const [key, source] of sources)
      if (changed.has(resolve(source.fileName))) sources.delete(key);
    const program = ts.createProgram({
      rootNames,
      options: compilerOptions,
      host,
      oldProgram: previous,
    });
    const roots = new Set(rootNames.map((name) => realpathSync(name)));
    const owned = program.getSourceFiles().filter((source) => {
      const filename = realpathSync(source.fileName);
      return (
        roots.has(filename) ||
        (includeDeclarations && filename.startsWith(packed + sep))
      );
    });
    const diagnostics = [
      ...(includeDeclarations ? program.getOptionsDiagnostics() : []),
      ...(includeDeclarations ? program.getGlobalDiagnostics() : []),
      ...owned
        .flatMap((source) => [
          program.getSyntacticDiagnostics(source),
          program.getSemanticDiagnostics(source),
        ])
        .flat(),
    ];
    previous = program;
    return { program, diagnostics };
  };
}
