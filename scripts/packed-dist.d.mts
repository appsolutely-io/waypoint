/** Checks an installed package's dist against the paths `npm pack` packed. */
export declare function checkPackedDist(
  packedPaths: readonly string[],
  sourceRoot: string,
  installedRoot: string,
): void;

export interface CodeExport {
  entry: string;
  specifier: string;
  conditions: Record<"import" | "require", { types: string; default: string }>;
}
export declare function codeExports(manifest: {
  name: string;
  exports?: Record<string, unknown>;
}): CodeExport[];
export declare function checkPackedImports(
  root: string,
  packedPaths: readonly string[],
): void;
