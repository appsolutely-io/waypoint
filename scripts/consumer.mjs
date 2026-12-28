import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  cpSync,
} from "node:fs";
import { dirname, resolve, join } from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { checkPackedDist, checkPackedImports } from "./packed-dist.mjs";
import { withConsumerRoot } from "./consumer-root.mjs";
import { EXAMPLE_PROBE_SUCCESS } from "./consumer-example-probe.mjs";

function checkConsumers(root) {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const name = manifest.name;
  const output = JSON.parse(
    execFileSync(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--pack-destination", root],
      { encoding: "utf8" },
    ),
  );
  const tarball = join(root, output[0].filename);
  execFileSync(
    process.execPath,
    [
      "--import",
      resolve("node_modules/tsx/dist/loader.mjs"),
      resolve("scripts/guide-types-probe.mts"),
      tarball,
    ],
    { stdio: "inherit" },
  );
  const unpacked = join(root, "packed");
  mkdirSync(unpacked, { recursive: true });
  execFileSync("tar", ["-xzf", tarball, "-C", unpacked]);
  checkPackedImports(
    join(unpacked, "package"),
    output[0].files.map((file) => file.path),
  );
  console.log(
    "Packed module specifiers match declared dependencies and entry roles",
  );
  for (const manager of ["npm", "pnpm"]) {
    const dir = join(root, manager);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "consumer-fixture",
        version: "1.0.0",
        private: true,
        type: "module",
      }),
    );
    const run = (bin, args) =>
      execFileSync(bin, args, { cwd: dir, stdio: "pipe", encoding: "utf8" });
    run(
      manager,
      manager === "npm"
        ? ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball]
        : ["add", "--ignore-scripts", tarball],
    );
    const installed = JSON.parse(
      readFileSync(join(dir, "node_modules", name, "package.json"), "utf8"),
    );
    assert.equal(installed.name, name);
    const hash = (path) =>
      createHash("sha256").update(readFileSync(path)).digest("hex");
    assert.equal(
      hash(join(dir, "node_modules", name, "dist/index.js")),
      hash("dist/index.js"),
    );
    const installedRoot = join(dir, "node_modules", name);
    // What the pack holds, not what the build left in dist.
    checkPackedDist(
      output[0].files.map((file) => file.path),
      ".",
      installedRoot,
    );
    writeFileSync(
      join(dir, "probe.mjs"),
      readFileSync(new URL("./consumer-probe.mjs", import.meta.url)),
    );
    for (const format of ["esm", "cjs"]) {
      process.stdout.write(run("node", ["probe.mjs", format, name]));
      process.stdout.write(
        run(process.execPath, [
          resolve("scripts/consumer-lazy-probe.mjs"),
          join(installedRoot, "dist"),
          format,
          "core",
        ]),
      );
    }
    process.stdout.write(
      execFileSync(
        process.execPath,
        [
          resolve("scripts/native-smoke.mjs"),
          join(installedRoot, "dist/index.js"),
        ],
        { encoding: "utf8" },
      ),
    );
    process.stdout.write(
      execFileSync(
        process.execPath,
        [
          resolve("scripts/native-smoke.mjs"),
          join(installedRoot, "dist/hooks/index.js"),
          "--allow-react",
          "--forbid=intl-messageformat",
        ],
        { encoding: "utf8" },
      ),
    );
    assert.deepEqual(installed.exports, manifest.exports);
    assert.equal(existsSync(join(dir, "node_modules/react")), false);
    // Development-only checks stay decidable by the consumer's bundler: the
    // published code keeps `process.env.NODE_ENV` for it to replace, in the
    // entry or a chunk it imports, at any depth.
    const withChunks = (entry) => {
      const seen = new Set();
      const texts = [];
      const visit = (file) => {
        if (seen.has(file)) return;
        seen.add(file);
        const text = readFileSync(file, "utf8");
        texts.push(text);
        for (const match of text.matchAll(
          /(?:from\s*|require\()["'](\.{1,2}\/[^"']+\.c?js)["']/g,
        ))
          visit(join(dirname(file), match[1]));
      };
      visit(entry);
      return texts.join("\n");
    };
    for (const entry of ["skin-antd/index", "messages/index"])
      for (const format of ["js", "cjs"])
        assert.match(
          withChunks(join(dir, `node_modules/${name}/dist/${entry}.${format}`)),
          /process\.env\.NODE_ENV/,
        );
    run("node", [
      "--input-type=module",
      "-e",
      `import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';import {SUPPORTED_PROTOCOLS} from '${name}';assert.deepEqual(SUPPORTED_PROTOCOLS,['1.2','1.1','1.0']);for(const entry of ${JSON.stringify(Object.keys(installed.exports).map((entry) => name + (entry === "." ? "" : entry.slice(1))))})assert.ok(import.meta.resolve(entry));`,
    ]);
    run("node", ["-e", `require('${name}');require('${name}/skin-default');`]);
    for (const format of ["esm", "cjs"]) {
      const load =
        format === "esm"
          ? `await import('${name}/browser')`
          : `require('${name}/browser')`;
      run("node", [
        ...(format === "esm" ? ["--input-type=module"] : []),
        "-e",
        `const api=${load};const platform=api.createBrowserPlatform();if(!Number.isFinite(platform.clock.now()))throw new Error('Invalid clock');api.createBrowserHttp('/api');const storage=api.createBrowserStorage({scope:'consumer'});if(typeof storage.clear!=='function')throw new Error('Invalid storage');`,
      ]);
    }
    for (const [extension, module] of [
      ["cts", "Node16"],
      ["mts", "NodeNext"],
    ]) {
      const probe = `browser-types.${extension}`;
      writeFileSync(
        join(dir, probe),
        `import { createBrowserPlatform, createBrowserHttp, createBrowserStorage,
          type PlatformPorts, type BrowserHttp, type BrowserStorage,
          type StoragePort, type HttpRequest, type StreamPort } from '${name}/browser';
    const platform: PlatformPorts = createBrowserPlatform();
    const http: BrowserHttp = createBrowserHttp('/api');
    const storage: BrowserStorage = createBrowserStorage({ scope: 'consumer' });
    const port: StoragePort = storage;
    const request: HttpRequest = http.request;
    const stream: StreamPort = http.stream;
    void [platform, port, request, stream, storage.clear()];
    `,
      );
      run(process.execPath, [
        resolve("node_modules/typescript/bin/tsc"),
        "--noEmit",
        "--strict",
        "--target",
        "ES2022",
        "--module",
        module,
        "--lib",
        "ES2022,DOM",
        probe,
      ]);
      console.log(`${manager}: browser ${module} declarations passed`);
    }
    cpSync(
      join(installedRoot, "examples/getting-started"),
      join(dir, "getting-started"),
      { recursive: true },
    );
    writeFileSync(
      join(dir, "getting-started-types.mts"),
      `import { createChatHandler, CONVERSATION_ID } from './getting-started/server.mjs';
  const service = createChatHandler({
    allowedHosts: ['chat.example'], allowedOrigins: ['https://page.example'],
    reply(message, { signal }) {
      const content: string = message.content;
      const createdAt: number = message.createdAt;
      const cancelled: boolean = signal.aborted;
      return { content: cancelled ? '' : content + String(createdAt) };
    }
  });
  void [CONVERSATION_ID, service.handle, service.close()];
  `,
    );
    run(process.execPath, [
      resolve("node_modules/typescript/bin/tsc"),
      "--noEmit",
      "--strict",
      "--target",
      "ES2022",
      "--module",
      "NodeNext",
      "--types",
      "node",
      "--typeRoots",
      resolve("node_modules/@types"),
      "getting-started-types.mts",
    ]);
    run("node", [
      "--input-type=module",
      "-e",
      "const {createChatHandler}=await import('./getting-started/server.mjs');await createChatHandler().close();",
    ]);
    const exampleOutput = run(process.execPath, [
      resolve("scripts/consumer-example-probe.mjs"),
      dir,
    ]);
    assert.ok(
      exampleOutput.split(/\r?\n/).includes(EXAMPLE_PROBE_SUCCESS),
      "Copied example probe did not report success",
    );
    process.stdout.write(exampleOutput);
    // A native host's text, with no UI peer installed: the formatter and the
    // locale it imports, in both module systems.
    run("node", [
      "--input-type=module",
      "-e",
      `import assert from 'node:assert/strict';import {createFormatter} from '${name}/messages';import en from '${name}/messages/en';import zh from '${name}/messages/zh-Hans';assert.equal(createFormatter('en',en)('chat.stop'),en['chat.stop']);assert.ok(createFormatter('zh-Hans',zh)('chat.stop'));`,
    ]);
    run("node", [
      "-e",
      `const assert=require('node:assert/strict');const {createFormatter}=require('${name}/messages');const en=require('${name}/messages/en').default;assert.equal(createFormatter('en',en)('chat.stop'),en['chat.stop']);`,
    ]);
    run(
      manager,
      manager === "npm"
        ? [
            "install",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "react@19",
            "react-dom@19",
            "antd@5",
            "@testing-library/react@16",
            "@types/react@19",
            "@types/react-dom@19",
          ]
        : [
            "add",
            "--ignore-scripts",
            "react@19",
            "react-dom@19",
            "antd@5",
            "@testing-library/react@16",
            "@types/react@19",
            "@types/react-dom@19",
          ],
    );
    for (const format of ["esm", "cjs"])
      process.stdout.write(
        run(process.execPath, [
          resolve("scripts/consumer-lazy-probe.mjs"),
          join(installedRoot, "dist"),
          format,
        ]),
      );
    process.stdout.write(
      run(process.execPath, [
        resolve("scripts/consumer-types.mjs"),
        dir,
        resolve("node_modules/typescript/bin/tsc"),
        join(installedRoot, "package.json"),
      ]),
    );
    process.stdout.write(
      run(process.execPath, [
        "--import",
        resolve("node_modules/tsx/dist/loader.mjs"),
        resolve("scripts/consumer-cli-probe.mts"),
        installedRoot,
      ]),
    );
    const codeEntries = Object.entries(installed.exports)
      .filter(([, entry]) => typeof entry === "object")
      .map(([entry]) => name + (entry === "." ? "" : entry.slice(1)));
    run("node", [
      "--input-type=module",
      "-e",
      `for(const entry of ${JSON.stringify(codeEntries)})await import(entry);const hooks=await import('${name}/hooks');for(const name of ['usePlanView','useBlockReply'])if(typeof hooks[name]!=='function')throw new Error(name);`,
    ]);
    run("node", [
      "-e",
      `for(const entry of ${JSON.stringify(codeEntries)})require(entry);`,
    ]);
    process.stdout.write(
      manager +
        ": prebuilt exports install and load without lifecycle scripts\n",
    );
  }
}
withConsumerRoot(process.argv[2], checkConsumers);
