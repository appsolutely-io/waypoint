import { Extractor, ExtractorConfig } from "@microsoft/api-extractor";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { codeExports } from "./packed-dist.mjs";
mkdirSync(".api-temp", { recursive: true });
mkdirSync("etc", { recursive: true });
for (const part of [
  "index",
  "browser/index",
  "react/index",
  "hooks/index",
  "messages/index",
  "messages/en/index",
  "messages/zh-Hans/index",
  "skin-default/index",
  "skin-antd/index",
  "testing/index",
]) {
  const name = part.replace("/index", "");
  // One report per entry, named flat: `messages/en` reports to messages-en.
  const report = name.replace(/\//g, "-");
  const only = process.argv.find((arg) => arg.startsWith("--entry="))?.slice(8);
  if (only && only !== name) continue;
  if (!existsSync(`dist/${part}.d.ts`)) {
    process.stderr.write(`Missing declaration entry: dist/${part}.d.ts\n`);
    process.exitCode = 1;
    continue;
  }
  const config = ExtractorConfig.prepare({
    configObject: {
      projectFolder: resolve("."),
      newlineKind: "lf",
      mainEntryPointFilePath: `<projectFolder>/dist/${part}.d.ts`,
      compiler: { tsconfigFilePath: "<projectFolder>/tsconfig.json" },
      apiReport: {
        enabled: true,
        reportFileName: `${report}.api.md`,
        reportFolder: "<projectFolder>/etc",
        reportTempFolder: "<projectFolder>/.api-temp",
      },
      docModel: { enabled: false },
      dtsRollup: { enabled: false },
      tsdocMetadata: { enabled: false },
      messages: {
        extractorMessageReporting: {
          "ae-missing-release-tag": { logLevel: "none" },
          "ae-forgotten-export": { logLevel: "error" },
        },
      },
    },
    configObjectFullPath: resolve(`.api-temp/${report}.json`),
    packageJsonFullPath: resolve("package.json"),
  });
  const result = Extractor.invoke(config, {
    localBuild: process.argv.includes("--local"),
    showVerboseMessages: false,
  });
  if (!result.succeeded) process.exitCode = 1;
  if (process.argv.includes("--local")) {
    const file = `etc/${report}.api.md`;
    writeFileSync(file, readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
  }
}

if (existsSync("package.json")) {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const metadata = Object.fromEntries(
    ["esm", "cjs"].map((format) => [
      format,
      JSON.parse(readFileSync(`dist/metafile-${format}.json`, "utf8")),
    ]),
  );
  const current = Object.fromEntries(
    codeExports(manifest)
      .sort((a, b) => a.entry.localeCompare(b.entry, "en"))
      .map(({ entry, conditions }) => {
        const names = ["import", "require"].map((condition, index) => {
          const format = index === 0 ? "esm" : "cjs";
          const file = conditions[condition].default.replace(/^\.\//, "");
          const output = metadata[format].outputs[file];
          assert.ok(
            output,
            `Missing runtime metafile entry: ${entry}: ${file}`,
          );
          return output.exports.filter((name) => name !== "__esModule").sort();
        });
        assert.deepEqual(
          names[0],
          names[1],
          `ESM/CommonJS runtime exports differ: ${entry}; rebuild both formats before npm run api:update`,
        );
        return [entry, names[0]];
      }),
  );
  const file = "etc/runtime-exports.json";
  if (process.argv.includes("--local"))
    writeFileSync(file, JSON.stringify(current, null, 2) + "\n");
  else {
    const recorded = existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8"))
      : {};
    const changes = [];
    for (const entry of [
      ...new Set([...Object.keys(current), ...Object.keys(recorded)]),
    ].sort()) {
      if (!(entry in current))
        changes.push(`${entry}: recorded entry absent from package.json`);
      else if (!(entry in recorded))
        changes.push(`${entry}: entry missing from record`);
      else {
        const added = current[entry].filter(
          (name) => !recorded[entry].includes(name),
        );
        const missing = recorded[entry].filter(
          (name) => !current[entry].includes(name),
        );
        if (added.length)
          changes.push(`${entry}: names added: ${added.join(", ")}`);
        if (missing.length)
          changes.push(`${entry}: names missing: ${missing.join(", ")}`);
      }
    }
    if (changes.length) {
      console.error(
        `Runtime export contract differs:\n${changes.join("\n")}\nReview the API change, then run npm run api:update`,
      );
      process.exitCode = 1;
    }
  }
}
