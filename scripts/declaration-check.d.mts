import type * as ts from "typescript";

export function createDeclarationChecker(
  compiler: typeof ts,
  options: ts.CompilerOptions,
  packedRoot: string,
): (
  rootNames: readonly string[],
  options?: ts.CompilerOptions,
  changedFiles?: readonly string[],
  includeDeclarations?: boolean,
) => { program: ts.Program; diagnostics: readonly ts.Diagnostic[] };
