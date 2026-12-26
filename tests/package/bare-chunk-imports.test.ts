import { expect, it } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
const { removeBareChunkImports } =
  require("../../scripts/bare-chunk-imports.cjs") as {
    removeBareChunkImports(root: string): void;
  };
const { withSharedChunks } = require("../../scripts/size-budgets.cjs") as {
  withSharedChunks(
    budgets: { name: string; path: string }[],
    options: { root: string; dist: string; shared: object[] },
  ): unknown;
};

it("removes only real bare imports and keeps metadata and coverage honest", () => {
  const root = mkdtempSync(join(tmpdir(), "waypoint-bare-imports-"));
  const removed = 'import /* keep comment */ "./chunk-AAAAAAAA.js";';
  const retained = [
    '// import "./chunk-AAAAAAAA.js";',
    "const text = 'import \"./chunk-AAAAAAAA.js\";';",
    'const template = `import "./chunk-AAAAAAAA.js";`;',
    'const regex = /import"chunk-AAAAAAAA.js"/;',
    'import { value } from "./chunk-BBBBBBBB.js";',
    'export { value } from "./chunk-CCCCCCCC.js";',
    'import "./chunk-BBBBBBBB.js";',
    'import "./chunk-CCCCCCCC.js";',
    'import "./styles.css";',
    'import "external-package";',
    'import "./chunk-DDDDDDDD.js";',
    'import "./other.js";',
    'export const load = () => import("./chunk-AAAAAAAA.js");',
  ].join("\n");
  const source = `${removed}\n${retained}`;
  const imports = [
    { path: "dist/chunk-AAAAAAAA.js", kind: "import-statement" },
    { path: "dist/chunk-AAAAAAAA.js", kind: "dynamic-import" },
    { path: "dist/chunk-BBBBBBBB.js", kind: "import-statement" },
    { path: "dist/chunk-CCCCCCCC.js", kind: "import-statement" },
    { path: "dist/styles.css", kind: "import-statement" },
    { path: "external-package", kind: "import-statement", external: true },
    {
      path: "dist/chunk-DDDDDDDD.js",
      kind: "import-statement",
      external: true,
    },
    { path: "dist/other.js", kind: "import-statement" },
  ];
  const output = (code: string, imports: object[] = []) => ({
    bytes: Buffer.byteLength(code),
    imports,
    inputs: { "src/fixture.ts": { bytesInOutput: 1 } },
    exports: [],
  });
  const codes = {
    "dist/index.js": source,
    "dist/chunk-AAAAAAAA.js": "export const unused = 1;",
    "dist/chunk-BBBBBBBB.js": "export const value = 2;",
    "dist/chunk-CCCCCCCC.js": "export const value = 3;",
    "dist/index.cjs": 'require("./chunk-AAAAAAAA.js");',
    "dist/other.js": "export {};",
  };
  const metadata = {
    inputs: { "src/fixture.ts": { bytes: 1 } },
    outputs: Object.fromEntries(
      Object.entries(codes).map(([file, code]) => [
        file,
        output(code, file === "dist/index.js" ? imports : []),
      ]),
    ),
  };
  try {
    mkdirSync(join(root, "dist"));
    for (const [file, code] of Object.entries(codes))
      writeFileSync(join(root, file), code);
    const metafile = join(root, "dist/metafile-esm.json");
    writeFileSync(metafile, JSON.stringify(metadata));
    removeBareChunkImports(root);
    const expected = `\n${retained}`
      .replace('import "./chunk-BBBBBBBB.js";', "")
      .replace('import "./chunk-CCCCCCCC.js";', "");
    expect(readFileSync(join(root, "dist/index.js"), "utf8")).toBe(expected);
    const updated = JSON.parse(
      readFileSync(metafile, "utf8"),
    ) as typeof metadata;
    expect(updated).toEqual({
      ...metadata,
      outputs: {
        ...metadata.outputs,
        "dist/index.js": {
          ...metadata.outputs["dist/index.js"],
          bytes: Buffer.byteLength(expected),
          imports: imports.slice(1),
        },
      },
    });
    for (const [file, code] of Object.entries(codes))
      if (file !== "dist/index.js")
        expect(readFileSync(join(root, file), "utf8")).toBe(code);
    expect(() =>
      withSharedChunks([{ name: "entry", path: "dist/index.js" }], {
        root,
        dist: "dist",
        shared: [],
      }),
    ).toThrow("No size budget measures chunk-AAAAAAAA.js");
    removeBareChunkImports(root);
    expect(readFileSync(join(root, "dist/index.js"), "utf8")).toBe(expected);
    expect(JSON.parse(readFileSync(metafile, "utf8"))).toEqual(updated);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("the ESM build has no bare imports of its own chunks", () => {
  const { outputs } = JSON.parse(
    readFileSync("dist/metafile-esm.json", "utf8"),
  ) as { outputs: Record<string, object> };
  const imports: string[] = [];
  for (const file of Object.keys(outputs).filter((file) =>
    file.endsWith(".js"),
  )) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    for (const statement of source.statements) {
      if (
        ts.isImportDeclaration(statement) &&
        !statement.importClause &&
        ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        const target = posix.normalize(
          posix.join(dirname(file), statement.moduleSpecifier.text),
        );
        if (
          Object.hasOwn(outputs, target) &&
          /^chunk-[A-Z0-9]+\.js$/.test(posix.basename(target))
        ) {
          imports.push(`${file}: ${statement.getText(source)}`);
        }
      }
    }
  }
  expect(imports, imports.join("\n")).toEqual([]);
});
