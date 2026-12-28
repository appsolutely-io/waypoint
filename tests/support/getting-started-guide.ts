import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import ts from "typescript";
import {
  cpSync,
  existsSync,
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
import { createDeclarationChecker } from "../../scripts/declaration-check.mjs";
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
export function guideProse(markdown: string): string {
  const tree = unified().use(remarkParse).parse(markdown);
  const render = (node: (typeof tree.children)[number]): string => {
    if (node.type === "html" || node.type === "code") return "";
    if (node.type === "text") return node.value;
    if (node.type === "inlineCode") return `\`${node.value}\``;
    if (node.type === "link" && /^https?:/.test(node.url))
      return `<${node.url}>`;
    return "children" in node ? node.children.map(render).join("") : "";
  };
  const paragraphs: string[] = [];
  const visit = (nodes: typeof tree.children): void => {
    for (const node of nodes) {
      if (node.type === "paragraph") paragraphs.push(render(node));
      else if ("children" in node && node.type !== "heading")
        visit(node.children);
    }
  };
  visit(tree.children);
  return paragraphs.join("\n");
}

export interface GuideTexts {
  empty: string;
  message: string;
  echo: string;
  reply: string;
  unavailable: string;
}

export function readGuideTexts(markdown: string): GuideTexts {
  const prose = guideProse(markdown);
  const match = (pattern: RegExp, name: string): RegExpExecArray => {
    const result = pattern.exec(prose);
    assert.ok(result, `Guide prose: ${name}`);
    return result;
  };
  const empty = match(/You should see “([^”]+)”/, "empty state");
  const unavailable = match(
    /If the server is down, startup shows “([^”]+)”/,
    "unavailable state",
  );
  const send = match(
    /^Type `([^`]+)` in Message, then press Send\. Your message appears, followed by `([^`]+)` as the reply arrives\./m,
    "send instruction",
  );
  const replacement = match(
    /^Run `[^`]+` again, open the page and send `([^`]+)`; the reply is now `([^`]+)`\./m,
    "replacement reply",
  );
  assert.equal(send[1], replacement[1], "Guide send instructions agree");
  return {
    empty: empty[1]!,
    message: send[1]!,
    echo: send[2]!,
    reply: replacement[2]!,
    unavailable: unavailable[1]!,
  };
}
const copyCommand =
  "cp -R node_modules/@appsolutely-io/waypoint/examples/getting-started ./getting-started";
const packageName = "@appsolutely-io/waypoint";

export function extractGuide(markdown: string): GuideBlocks {
  const blocks = new Map<GuideBlock, string>();
  const tree = unified().use(remarkParse).parse(markdown);
  const collect = (nodes: typeof tree.children): void => {
    for (const node of nodes) {
      if (node.type !== "code") {
        if ("children" in node) collect(node.children);
        continue;
      }
      if (!node.meta?.trim())
        throw new Error(
          `Unlabelled guide block: ${node.lang ?? "plain"} at line ${node.position?.start.line ?? "unknown"}`,
        );
      const label = guideBlocks.find((name) => name === node.meta!.trim());
      if (!label) throw new Error(`Unknown guide block: ${node.meta}`);
      if (blocks.has(label)) throw new Error(`Duplicate guide block: ${label}`);
      blocks.set(label, node.value);
    }
  };
  collect(tree.children);
  for (const label of guideBlocks)
    if (!blocks.get(label)?.trim())
      throw new Error(`Missing guide block: ${label}`);
  guideDependencyManifests(blocks.get("setup")!);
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

function installedManifest(name: string, from: string): string | undefined {
  let directory = from;
  for (;;) {
    const file = join(directory, "node_modules", name, "package.json");
    if (existsSync(file)) return file;
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

export function guideDependencyManifests(setup: string): string[] {
  const lines = setup.split("\n");
  assert.deepEqual(
    lines.slice(0, 2),
    ["npm init -y", "npm pkg set type=module"],
    "Guide setup commands initialise the project",
  );
  const manifests = lines.slice(2).flatMap((line) => {
    const install = /^npm install (?:--save-dev )?--save-exact (.+)$/.exec(
      line,
    );
    assert.ok(install, "Unsupported guide install command");
    return install[1]!
      .trim()
      .split(/\s+/)
      .map((specifier) => {
        const selection =
          /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)@(next|0|[1-9]\d*)$/.exec(
            specifier,
          );
        assert.ok(
          selection,
          `Unsupported guide package selection: ${specifier}`,
        );
        const name = selection[1]!;
        const requested = selection[2]!;
        const file =
          name === packageName
            ? resolve("package.json")
            : installedManifest(name, process.cwd());
        assert.ok(file, `Missing installed guide package: ${name}`);
        if (requested === "next")
          assert.equal(
            name,
            packageName,
            "Only the packed candidate uses next",
          );
        else {
          const manifest = JSON.parse(readFileSync(file, "utf8")) as {
            version?: string;
          };
          assert.equal(
            Number(manifest.version?.split(".")[0]),
            Number(requested),
            `Installed guide major does not match: ${name}`,
          );
        }
        return file;
      });
  });
  assert.ok(manifests.length, "Guide setup commands must install packages");
  return manifests;
}

function linkGuideDependencies(root: string, blocks: GuideBlocks): void {
  const queue = guideDependencyManifests(blocks.get("setup")!);
  const visited = new Set<string>();
  const linked = new Set([packageName]);
  for (const file of queue) {
    const canonical = realpathSync(file);
    if (visited.has(canonical)) continue;
    visited.add(canonical);
    const manifest = JSON.parse(readFileSync(file, "utf8")) as {
      name: string;
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    };
    if (!linked.has(manifest.name)) {
      const destination = join(root, "node_modules", manifest.name);
      mkdirSync(dirname(destination), { recursive: true });
      symlinkSync(dirname(file), destination, "dir");
      linked.add(manifest.name);
    }
    const dependencies = new Map<string, boolean>(
      Object.keys(manifest.dependencies ?? {}).map((name) => [name, false]),
    );
    for (const name of Object.keys(manifest.peerDependencies ?? {}))
      if (!manifest.peerDependenciesMeta?.[name]?.optional)
        dependencies.set(name, false);
    for (const name of Object.keys(manifest.optionalDependencies ?? {}))
      dependencies.set(name, true);
    for (const [name, optional] of dependencies) {
      const dependency = installedManifest(name, dirname(file));
      if (!dependency && optional) continue;
      assert.ok(dependency, `Missing installed guide dependency: ${name}`);
      queue.push(dependency);
    }
  }
}

export function prepareGuide(
  blocks: GuideBlocks,
  archive?: string,
): {
  root: string;
  installed: string;
  tarball: string;
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "waypoint-guide-")));
  try {
    let tarball: string;
    let paths: string[];
    if (archive) {
      tarball = resolve(archive);
      paths = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" })
        .trim()
        .split("\n")
        .map((name) => {
          assert.ok(
            name.startsWith("package/") && !name.split("/").includes(".."),
            "Packed guide archive path",
          );
          return name.slice("package/".length);
        });
    } else {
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
      tarball = join(root, packed.filename);
      paths = packed.files.map((file) => file.path);
    }
    const installed = join(root, "node_modules", packageName);
    mkdirSync(installed, { recursive: true });
    execFileSync("tar", [
      "-xzf",
      tarball,
      "--strip-components=1",
      "-C",
      installed,
    ]);
    checkPackedDist(paths, process.cwd(), installed);
    checkPackedImports(installed, paths);
    cpSync(
      join(installed, "examples/getting-started"),
      join(root, "getting-started"),
      {
        recursive: true,
      },
    );
    linkGuideDependencies(root, blocks);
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

export function createGuideTypecheck(root: string): (
  changedFiles?: readonly string[],
) => {
  status: number;
  output: string;
  program: ts.Program;
} {
  const rootNames = [join(root, "main.tsx"), join(root, "vite.config.ts")];
  const options: ts.CompilerOptions = {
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
  };
  const check = createDeclarationChecker(
    ts,
    options,
    join(root, "node_modules", packageName),
  );
  let initial = true;
  return (changedFiles = []) => {
    const { program, diagnostics } = check(
      rootNames,
      options,
      changedFiles,
      initial,
    );
    initial = false;
    return {
      status: diagnostics.length ? 1 : 0,
      program,
      output: ts.formatDiagnostics(diagnostics, {
        getCurrentDirectory: () => root,
        getCanonicalFileName: (file) => file,
        getNewLine: () => "\n",
      }),
    };
  };
}
