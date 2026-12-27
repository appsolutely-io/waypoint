import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(process.argv[2]);
const compiler = resolve(process.argv[3]);
const manifest = JSON.parse(readFileSync(process.argv[4], "utf8"));
const entries = Object.entries(manifest.exports ?? {}).flatMap(
  ([entry, conditions]) => {
    const message = `Code export ${entry} must declare import and require type conditions`;
    if (typeof conditions === "string") {
      assert.match(conditions, /\.(?:css|json)$/, message);
      return [];
    }
    assert.ok(conditions && typeof conditions === "object", message);
    for (const format of ["import", "require"]) {
      assert.equal(typeof conditions[format]?.types, "string", message);
      assert.equal(typeof conditions[format]?.default, "string", message);
    }
    return [manifest.name + (entry === "." ? "" : entry.slice(1))];
  },
);
assert.ok(entries.length > 0, "No code exports selected");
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
  const config = `${file}.json`;
  writeFileSync(
    join(root, config),
    JSON.stringify({
      compilerOptions: {
        noEmit: true,
        strict: true,
        skipLibCheck: true,
        target: "ES2022",
        module,
        moduleResolution: module,
        jsx: "react-jsx",
        types: [],
      },
      files: [file],
    }),
  );
  execFileSync(process.execPath, [compiler, "--project", config], {
    cwd: root,
    stdio: "inherit",
  });
}
console.log(
  `${entries.length} code exports: CommonJS node16 and ESM types passed`,
);
