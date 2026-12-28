import { expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { createDeclarationChecker } from "../../scripts/declaration-check.mjs";

it("reuses unchanged syntax trees and checks an edited page", () => {
  const root = mkdtempSync(join(tmpdir(), "declaration-cache-"));
  try {
    const packed = join(root, "packed");
    mkdirSync(packed);
    const page = join(root, "page.ts");
    const config = join(root, "config.ts");
    writeFileSync(config, "export {};");
    writeFileSync(join(packed, "index.d.ts"), "export type Value = number;");
    const prefix = 'import type {Value} from "./packed/index";';
    writeFileSync(page, `${prefix} export const value: Value = 1;`);
    const options: ts.CompilerOptions = {
      noEmit: true,
      strict: true,
      types: [],
      lib: ["lib.es2022.d.ts"],
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    };
    const check = createDeclarationChecker(ts, options, packed);
    const first = check([page, config]);
    expect(first.diagnostics).toHaveLength(0);
    writeFileSync(page, `${prefix} export const value: Value = "wrong";`);
    const changed = check([page, config], options, [page], false);
    expect(
      changed.program.getSourceFile(config) ===
        first.program.getSourceFile(config),
      "Unchanged config SourceFile is reused",
    ).toBe(true);
    expect(
      changed.program.getSourceFile(page) === first.program.getSourceFile(page),
      "Edited page SourceFile is replaced",
    ).toBe(false);
    expect(
      changed.diagnostics.some((diagnostic) => diagnostic.code === 2322),
    ).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([false, true])(
  "checks packed declarations while excluding third-party diagnostics: %s",
  (brokenPacked) => {
    const root = mkdtempSync(join(tmpdir(), "declaration-owned-"));
    try {
      const packed = join(root, "packed");
      const peer = join(root, "peer");
      mkdirSync(packed);
      mkdirSync(peer);
      writeFileSync(
        join(peer, "index.d.ts"),
        "export type Peer = MissingPeer;",
      );
      writeFileSync(
        join(packed, "index.d.ts"),
        'export type {Peer} from "../peer/index"; export type Value = ' +
          (brokenPacked ? "MissingOwned" : "number") +
          ";",
      );
      const page = join(root, "page.ts");
      writeFileSync(
        page,
        'import type {Value} from "./packed/index"; export const value: Value = 1;',
      );
      const check = createDeclarationChecker(
        ts,
        {
          noEmit: true,
          strict: true,
          types: [],
          lib: ["lib.es2022.d.ts"],
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
        },
        packed,
      );
      const result = check([page]);
      const messages = result.diagnostics
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))
        .join("\n");
      expect(messages).not.toContain("MissingPeer");
      if (brokenPacked) expect(messages).toContain("MissingOwned");
      else expect(result.diagnostics).toHaveLength(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
