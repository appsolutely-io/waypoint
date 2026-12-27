import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const hash = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
const files = (dir) =>
  readdirSync(dir, { recursive: true })
    .map(String)
    .filter((file) => statSync(join(dir, file)).isFile())
    .map((file) => file.split("\\").join("/"));

/**
 * Checks an installed package's dist against what `npm pack` packed (its
 * file paths, relative to the package root): no build metafile is packed,
 * every packed dist file is installed byte for byte as built, and the
 * installed dist holds nothing else.
 */
export function checkPackedDist(packedPaths, sourceRoot, installedRoot) {
  const packed = packedPaths.filter((path) => path.startsWith("dist/")).sort();
  assert.ok(packed.length > 0, "the pack has no dist files");
  assert.deepEqual(
    packed.filter((path) => /(^|\/)metafile-[^/]*\.json$/.test(path)),
    [],
    "a build metafile is packed",
  );
  for (const path of packed)
    assert.equal(
      hash(join(installedRoot, path)),
      hash(join(sourceRoot, path)),
      `${path} differs from the build`,
    );
  assert.deepEqual(
    files(join(installedRoot, "dist"))
      .map((file) => `dist/${file}`)
      .sort(),
    packed,
    "the installed dist differs from the pack",
  );
}

export function codeExports(manifest) {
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
      return [
        {
          entry,
          specifier: manifest.name + (entry === "." ? "" : entry.slice(1)),
          conditions,
        },
      ];
    },
  );
  assert.ok(entries.length > 0, "No code exports selected");
  return entries;
}
