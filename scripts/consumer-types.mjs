import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(process.argv[2]);
const compiler = resolve(process.argv[3]);
const manifest = JSON.parse(readFileSync(process.argv[4], "utf8"));
const entries = Object.entries(manifest.exports)
  .filter(([, entry]) => typeof entry === "object")
  .map(([entry]) => manifest.name + (entry === "." ? "" : entry.slice(1)));
for (const [extension, module] of [
  ["cts", "Node16"],
  ["mts", "NodeNext"],
]) {
  const file = `types-probe.${extension}`;
  writeFileSync(
    join(root, file),
    entries
      .map(
        (entry, index) =>
          `import * as entry${index} from ${JSON.stringify(entry)};\nvoid entry${index};`,
      )
      .join("\n"),
  );
  execFileSync(
    process.execPath,
    [
      compiler,
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "--target",
      "ES2022",
      "--module",
      module,
      "--moduleResolution",
      module,
      "--jsx",
      "react-jsx",
      file,
    ],
    { cwd: root, stdio: "inherit" },
  );
}
console.log(
  `${entries.length} code exports: CommonJS node16 and ESM types passed`,
);
