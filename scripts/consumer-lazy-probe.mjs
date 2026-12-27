import { readdirSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";

const root = process.argv[2];
const format = process.argv[3];
if (!["esm", "cjs"].includes(format)) throw new Error("Expected esm or cjs");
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
if (process.argv[4] === "core") {
  const core = [...entries].filter(
    (entry) =>
      !entry.includes("/") && files.includes(entry.replace(/\.c?js$/, ".d.ts")),
  );
  for (const entry of core) await load(entry);
  console.log(
    `${format}: ${core.length} core runtime files loaded without DOM`,
  );
} else {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
  });
  try {
    for (const entry of entries) await load(entry);
    console.log(`${format}: ${entries.size} packed runtime files loaded`);
  } finally {
    dom.window.close();
  }
}
