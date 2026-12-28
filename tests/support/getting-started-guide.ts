import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import ts from "typescript";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { unified } from "unified";
import remarkParse from "remark-parse";
import {
  checkPackedDist,
  checkPackedImports,
} from "../../scripts/packed-dist.mjs";

export const guidePath: string = resolve("docs/getting-started.md");
export const guideBlocks = [
  "setup",
  "server",
  "index.html",
  "main.tsx",
  "vite.config.ts",
  "page",
  "getting-started/start.mjs",
] as const;
type GuideBlock = (typeof guideBlocks)[number];
export type GuideBlocks = ReadonlyMap<GuideBlock, string>;
export const guideLauncher: string = "getting-started/start.mjs";
const copyCommand =
  "cp -R node_modules/@appsolutely-io/waypoint/examples/getting-started ./getting-started";
const packageName = "@appsolutely-io/waypoint";

export function extractGuide(markdown: string): GuideBlocks {
  const blocks = new Map<GuideBlock, string>();
  for (const node of unified().use(remarkParse).parse(markdown).children) {
    if (node.type !== "code" || !node.meta) continue;
    const label = guideBlocks.find((name) => name === node.meta);
    if (!label) throw new Error(`Unknown guide block: ${node.meta}`);
    if (blocks.has(label)) throw new Error(`Duplicate guide block: ${label}`);
    blocks.set(label, node.value);
  }
  for (const label of guideBlocks)
    if (!blocks.get(label)?.trim())
      throw new Error(`Missing guide block: ${label}`);
  assert.equal(
    blocks.get("setup"),
    [
      "npm init -y",
      "npm pkg set type=module",
      "npm install --save-exact @appsolutely-io/waypoint@next react@19 react-dom@19",
      "npm install --save-dev --save-exact vite@7 typescript@5 @types/node@22 @types/react@19 @types/react-dom@19",
    ].join("\n"),
    "Guide setup commands must install the shown peers and tools",
  );
  const server = blocks.get("server")!.split("\n");
  assert.equal(server[0], copyCommand, "Copy the installed example directory");
  assert.equal(server.length, 2, "Server block needs copy and launch commands");
  assert.equal(
    server[1],
    `node ${guideLauncher}`,
    `Invalid guide launcher: ${server[1]}`,
  );
  assert.equal(blocks.get("page"), "npx vite", "Use the shown Vite command");
  return blocks;
}

export function writeGuidePage(root: string, blocks: GuideBlocks): void {
  for (const name of ["index.html", "main.tsx", "vite.config.ts"] as const)
    writeFileSync(join(root, name), blocks.get(name)! + "\n");
}

export function prepareGuide(blocks: GuideBlocks): {
  root: string;
  installed: string;
  tarball: string;
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "waypoint-guide-")));
  try {
    const output = JSON.parse(
      execFileSync(
        "npm",
        ["pack", "--json", "--ignore-scripts", "--pack-destination", root],
        {
          encoding: "utf8",
          timeout: 15_000,
        },
      ),
    ) as { filename: string; files: { path: string }[] }[];
    const packed = output[0]!;
    const tarball = join(root, packed.filename);
    const installed = join(root, "node_modules", packageName);
    mkdirSync(installed, { recursive: true });
    execFileSync("tar", [
      "-xzf",
      tarball,
      "--strip-components=1",
      "-C",
      installed,
    ]);
    const paths = packed.files.map((file) => file.path);
    checkPackedDist(paths, process.cwd(), installed);
    checkPackedImports(installed, paths);
    cpSync(
      join(installed, "examples/getting-started"),
      join(root, "getting-started"),
      {
        recursive: true,
      },
    );
    const manifest = JSON.parse(readFileSync("package.json", "utf8")) as {
      dependencies: Record<string, string>;
      peerDependencies: Record<string, string>;
    };
    const links = new Set([
      ...Object.keys(manifest.dependencies),
      ...Object.keys(manifest.peerDependencies),
      "@types",
      "scheduler",
      "vite",
    ]);
    for (const name of links) {
      const destination = join(root, "node_modules", name);
      mkdirSync(dirname(destination), { recursive: true });
      symlinkSync(resolve("node_modules", name), destination, "dir");
    }
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ private: true, type: "module" }),
    );
    writeGuidePage(root, blocks);
    return { root, installed, tarball };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

export function typecheckGuide(
  root: string,
  oldProgram?: ts.Program,
): {
  status: number;
  output: string;
  program: ts.Program;
} {
  const program = ts.createProgram({
    rootNames: [
      join(root, "main.tsx"),
      join(root, "vite.config.ts"),
      join(root, "node_modules/vite/client.d.ts"),
    ],
    options: {
      noEmit: true,
      strict: true,
      skipLibCheck: false,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
      types: ["node"],
      typeRoots: [join(root, "node_modules/@types")],
    },
    oldProgram,
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  return {
    status: diagnostics.length ? 1 : 0,
    output: ts.formatDiagnostics(diagnostics, {
      getCurrentDirectory: () => root,
      getCanonicalFileName: (file) => file,
      getNewLine: () => "\n",
    }),
    program,
  };
}
