import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import buildEntries from "./build-entries.json" with { type: "json" };
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

// The browser named-character decoder initializes a document element in the Markdown source entry.
const DOM_SOURCE_ENTRIES = ["markdown"];
const root = resolve(process.argv[2]);
const format = process.argv[3];
const phase = process.argv[4] ?? "all";
assert.ok(["esm", "cjs"].includes(format), "Expected esm or cjs");
assert.ok(["core", "all", "dom"].includes(phase), "Expected core, all or dom");
const require = createRequire(import.meta.url);
const files = readdirSync(root, { recursive: true, encoding: "utf8" });
const extension = format === "esm" ? ".js" : ".cjs";
const entries = new Set([
  ...files.filter((file) => file.endsWith(extension) && file !== "cli.js"),
  ...files
    .filter(
      (file) =>
        file.endsWith(".d.ts") &&
        files.some(
          (candidate) =>
            candidate === file.replace(/\.d\.ts$/, ".js") ||
            candidate === file.replace(/\.d\.ts$/, ".cjs"),
        ),
    )
    .map((file) => file.replace(/\.d\.ts$/, extension)),
]);
const load = async (entry) => {
  const path = join(root, entry);
  if (format === "esm") await import(pathToFileURL(path).href);
  else require(path);
};
const withoutDOM = () => {
  assert.equal(
    typeof window,
    "undefined",
    "Plain Node probe must have no window",
  );
  assert.equal(
    typeof document,
    "undefined",
    "Plain Node probe must have no document",
  );
};
if (phase === "core") {
  assert.ok(entries.size > 0, "No runtime files selected for core");
  const core = Object.keys(buildEntries)
    .filter((name) => !name.includes("/"))
    .map((name) => name + extension);
  assert.ok(core.length > 0, "No runtime files selected for core");
  for (const entry of core) {
    const name = entry.slice(0, -extension.length);
    assert.ok(
      files.includes(`${name}.d.${format === "esm" ? "ts" : "cts"}`),
      `Missing core declaration: ${name}`,
    );
    assert.ok(files.includes(entry), `Missing core runtime file: ${entry}`);
    withoutDOM();
    await load(entry);
    withoutDOM();
  }
  console.log(
    `${format}: ${core.length} core runtime files loaded without DOM`,
  );
} else {
  assert.ok(entries.size > 0, "No runtime files selected for packed checks");
  const domEntries = DOM_SOURCE_ENTRIES.map((source) => {
    const matches = [...entries].filter(
      (entry) => /^(.*)-[A-Z0-9]{8}\.(?:js|cjs)$/.exec(entry)?.[1] === source,
    );
    assert.equal(
      matches.length,
      1,
      `Expected one packed DOM exception for source entry ${source}`,
    );
    return matches[0];
  });
  if (phase === "dom") {
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM("<!doctype html><html><body></body></html>");
    Object.assign(globalThis, { document: dom.window.document });
    try {
      for (const entry of domEntries) await load(entry);
    } finally {
      dom.window.close();
    }
  } else {
    for (const entry of entries) {
      withoutDOM();
      if (domEntries.includes(entry)) {
        await assert.rejects(
          () => load(entry),
          (error) =>
            error instanceof ReferenceError &&
            error.message === "document is not defined",
          `DOM exception no longer needed or failed for another reason: ${entry}`,
        );
      } else await load(entry);
      withoutDOM();
    }
    execFileSync(
      process.execPath,
      [fileURLToPath(import.meta.url), root, format, "dom"],
      { stdio: "pipe" },
    );
    console.log(
      `${format}: ${entries.size} packed runtime files loaded; DOM exceptions verified in isolation`,
    );
  }
}
