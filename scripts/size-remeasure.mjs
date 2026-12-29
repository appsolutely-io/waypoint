import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseLimit, proposeBudgets, rewriteLimits } from "./size-limits.mjs";

const { sizeNodeMajor, checkSizeRuntime } = createRequire(import.meta.url)(
  "./size-runtime.cjs",
);
const usage =
  "Usage: npm run size:remeasure -- [--write]\nExit codes: 0 within limits; 1 budget overrun; 2 wrong usage; 3 run error.";

function documentationFiles(root) {
  const files = [];
  const visit = (directory) => {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && entry.name.endsWith(".md")) files.push(path);
    }
  };
  if (existsSync(join(root, "README.md"))) files.push(join(root, "README.md"));
  visit(join(root, "docs"));
  return files.sort();
}

function reportDocumentation(root, changes, budgetNames) {
  const longestNames = [...budgetNames].sort((a, b) => b.length - a.length);
  console.log(
    "Review measurement/headroom comments beside the changed config limits.",
  );
  for (const file of documentationFiles(root)) {
    readFileSync(file, "utf8")
      .split(/\r?\n/)
      .forEach((line, index) => {
        const tableName = line.trimStart().startsWith("|")
          ? line.split("|")[1]?.trim().toLowerCase()
          : undefined;
        const mentionedNames = new Set();
        if (tableName !== undefined) mentionedNames.add(tableName);
        else {
          let remaining = line;
          for (const name of longestNames) {
            const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const stripped = remaining.replace(
              new RegExp(`\\b${escaped}\\b`, "gi"),
              " ",
            );
            if (stripped !== remaining) mentionedNames.add(name.toLowerCase());
            remaining = stripped;
          }
        }
        const matching = changes.filter((change) => {
          const mentionsName = mentionedNames.has(change.name.toLowerCase());
          const mentionsLimit =
            mentionedNames.size === 0 &&
            [...line.matchAll(/\b\d+(?:\.\d+)?\s*k?b\b/gi)].some(
              ([value]) =>
                parseLimit(value).bytes === parseLimit(change.previous).bytes,
            );
          return (
            mentionsLimit ||
            (mentionsName && /\d+(?:\.\d+)?\s*k?b\b/i.test(line))
          );
        });
        if (matching.length)
          console.log(
            `Review ${relative(root, file)}:${index + 1} (${matching.map((change) => change.name).join(", ")})`,
          );
      });
  }
  console.log(
    "State the old and new limit, the measurement and the reason in the PR.",
  );
}

export function runRemeasure(root, write = false) {
  const config = join(root, ".size-limit.cjs");
  if (
    !existsSync(join(root, "dist/metafile-esm.json")) ||
    !existsSync(join(root, "dist/index.js"))
  )
    throw new Error(
      "Build outputs are missing. Run npm run build before npm run size:remeasure.",
    );
  const source = readFileSync(config, "utf8");
  const run = spawnSync(
    process.execPath,
    [
      join(root, "node_modules/size-limit/bin.js"),
      "--config",
      config,
      "--json",
    ],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (run.error || run.signal || ![0, 1].includes(run.status))
    throw new Error(
      `size-limit did not complete: ${run.error?.message ?? run.signal ?? run.status}`,
    );
  let measurements;
  try {
    measurements = JSON.parse(run.stdout);
  } catch {
    throw new Error(
      `size-limit did not return measurement JSON. ${run.stderr.trim()}`,
    );
  }
  if (typeof measurements?.error === "string")
    throw new Error(`size-limit failed: ${measurements.error}`);
  const proposals = proposeBudgets(measurements);
  const rewritten = rewriteLimits(source, proposals);
  const overLimit = proposals.some((row) => row.overLimit);
  if (run.status !== (overLimit ? 1 : 0))
    throw new Error("size-limit exit status disagrees with its measurements");
  console.log(
    "Name | Current limit (B) | Measured (B) | Proposed limit (B) | Over current limit",
  );
  for (const row of proposals)
    console.log(
      `${row.name} | ${row.currentLimit} | ${row.size} | ${row.proposedLimit} | ${row.overLimit ? "YES" : "no"}`,
    );
  if (write && rewritten.changes.length) {
    if (readFileSync(config, "utf8") !== source)
      throw new Error(
        "Config changed during measurement; rerun before writing.",
      );
    writeFileSync(config, rewritten.source);
    console.log("--- a/.size-limit.cjs\n+++ b/.size-limit.cjs");
    for (const change of rewritten.changes)
      console.log(
        `@@ -${change.line} +${change.line} @@\n-${change.before}\n+${change.after}`,
      );
    reportDocumentation(
      root,
      rewritten.changes,
      proposals.map((row) => row.name),
    );
  }
  console.log(
    write
      ? `${rewritten.changes.length} limit(s) raised; exit status uses the original limits.`
      : "Dry run: no files changed. Use --write to raise proposed limits.",
  );
  console.log(
    `${proposals.length} budgets measured; ${proposals.filter((row) => row.overLimit).length} over current limits.`,
  );
  return overLimit ? 1 : 0;
}

function main(args) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return 0;
  }
  if (args.length > 1 || (args.length === 1 && args[0] !== "--write")) {
    console.error(usage);
    return 2;
  }
  try {
    try {
      checkSizeRuntime(process.versions.node, "npm run size:remeasure");
    } catch (error) {
      const argumentsToRepeat = [fileURLToPath(import.meta.url), ...args]
        .map((argument) => `'${argument.replaceAll("'", "'\\''")}'`)
        .join(" ");
      throw new Error(
        `${error.message}\nRun: npx --yes -p node@${sizeNodeMajor} -- node ${argumentsToRepeat}`,
      );
    }
    return runRemeasure(
      fileURLToPath(new URL("../", import.meta.url)),
      args[0] === "--write",
    );
  } catch (error) {
    console.error(error.message);
    return 3;
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
