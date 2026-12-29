import ts from "typescript";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const { parse: parseBytes } = createRequire(
  createRequire(import.meta.url).resolve("size-limit/package.json"),
)("bytes-iec");

export function measureBudgets(root, command) {
  const config = join(root, ".size-limit.cjs");
  const index = "dist/index.js";
  const metafile = "dist/metafile-esm.json";
  const hasIndex = existsSync(join(root, index));
  if (!hasIndex || !existsSync(join(root, metafile))) {
    const detail = hasIndex
      ? `${metafile} is missing: run the build again`
      : `Size Limit can’t find files at ${index}`;
    throw new Error(
      `Build outputs are missing. Run npm run build before ${command}.\n${detail}`,
    );
  }
  const source = readFileSync(config, "utf8");
  const run = spawnSync(
    process.execPath,
    [
      join(root, "node_modules/size-limit/bin.js"),
      "--config",
      config,
      "--json",
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (run.error || run.signal)
    throw new Error(
      `size-limit did not complete: ${run.error?.message ?? run.signal}`,
    );
  const stderr = run.stderr.trim();
  let measurements;
  try {
    measurements = JSON.parse(run.stdout);
  } catch {
    throw new Error(
      `size-limit did not return measurement JSON (exit ${run.status}).${stderr ? ` ${stderr}` : ""}`,
    );
  }
  if (typeof measurements?.error === "string")
    throw new Error(`size-limit failed: ${measurements.error}`);
  if (run.status !== 0 && run.status !== 1)
    throw new Error(
      `size-limit did not complete: exit ${run.status}.${stderr ? ` ${stderr}` : ""}`,
    );
  const proposals = proposeBudgets(measurements);
  const overLimit = proposals.some((row) => row.overLimit);
  if (run.status !== (overLimit ? 1 : 0))
    throw new Error("size-limit exit status disagrees with its measurements");
  const rewritten = rewriteLimits(source, proposals);
  return { config, source, proposals, overLimit, rewritten };
}

const roundingBytes = 100;
const headroomPercent = 5;
const maximumMeasuredBytes = Math.floor(
  Number.MAX_SAFE_INTEGER / (100 + headroomPercent),
);

function isByteCount(value) {
  return (
    Number.isSafeInteger(value) && value >= 0 && value <= maximumMeasuredBytes
  );
}

export function roundLimit(size) {
  if (!isByteCount(size)) throw new Error("Invalid measured byte count");
  return (
    Math.ceil((size * (100 + headroomPercent)) / (100 * roundingBytes)) *
    roundingBytes
  );
}

export function proposeBudgets(measurements) {
  if (!Array.isArray(measurements) || measurements.length === 0)
    throw new Error("Missing size-limit measurements");
  const names = new Set();
  return measurements.map((row) => {
    if (typeof row?.name !== "string" || row.name.length === 0)
      throw new Error("A size-limit measurement has no name");
    if (names.has(row.name))
      throw new Error(`Duplicate size-limit measurement for ${row.name}`);
    if (!isByteCount(row.size) || row.size === 0)
      throw new Error(
        `No size-limit measurement for ${row.name}: check that its files exist and are not empty`,
      );
    if (!isByteCount(row.sizeLimit) || row.passed !== row.size <= row.sizeLimit)
      throw new Error(`Invalid size-limit measurement for ${row.name}`);
    names.add(row.name);
    return {
      name: row.name,
      currentLimit: row.sizeLimit,
      size: row.size,
      proposedLimit: roundLimit(row.size),
      overLimit: row.size > row.sizeLimit,
    };
  });
}

export function parseLimit(value) {
  const match = /^(\d+(?:\.(\d+))?)(\s*)(k?b)$/i.exec(value);
  if (!match) throw new Error(`Unsupported config limit: ${value}`);
  const multiplier = match[4].toLowerCase() === "kb" ? 1000 : 1;
  return {
    bytes: parseBytes(value),
    digits: match[2]?.length ?? 0,
    separator: match[3],
    unit: match[4],
    multiplier,
  };
}

function formatLimit(previous, bytes) {
  const parsed = parseLimit(previous);
  const value = bytes / parsed.multiplier;
  const digits = Math.max(parsed.digits, Number.isInteger(value) ? 0 : 1);
  const limit = `${value.toFixed(digits)}${parsed.separator}${parsed.unit}`;
  return parseBytes(limit) === bytes ? limit : `${bytes} B`;
}

export function rewriteLimits(source, proposals) {
  const file = ts.createSourceFile(
    ".size-limit.cjs",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  if (file.parseDiagnostics.length)
    throw new Error("Invalid size config syntax");
  const entries = new Map();
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const properties = node.properties.filter(ts.isPropertyAssignment);
      const named = properties.filter(
        (property) => property.name.text === "name",
      );
      const limits = properties.filter(
        (property) => property.name.text === "limit",
      );
      if (named.length && limits.length) {
        if (
          named.length !== 1 ||
          limits.length !== 1 ||
          !ts.isStringLiteral(named[0].initializer) ||
          !ts.isStringLiteral(limits[0].initializer)
        )
          throw new Error(
            "Config budgets require unique literal names and limits",
          );
        const name = named[0].initializer.text;
        if (entries.has(name))
          throw new Error(`Duplicate config budget: ${name}`);
        entries.set(name, limits[0].initializer);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (
    entries.size !== proposals.length ||
    new Set(proposals.map((row) => row.name)).size !== proposals.length
  )
    throw new Error("Config and measurement budgets do not match");
  const changes = [];
  for (const row of proposals) {
    const literal = entries.get(row.name);
    if (!literal) throw new Error(`Config budget missing: ${row.name}`);
    const previous = literal.text;
    if (parseLimit(previous).bytes !== row.currentLimit)
      throw new Error(`Config limit changed for ${row.name}`);
    if (row.proposedLimit <= row.currentLimit) continue;
    const start = literal.getStart(file) + 1;
    const end = literal.getEnd() - 1;
    const line = file.getLineAndCharacterOfPosition(start).line + 1;
    const limit = formatLimit(previous, row.proposedLimit);
    const before = source.split(/\r?\n/)[line - 1];
    const lineStart = source.lastIndexOf("\n", start - 1) + 1;
    const column = start - lineStart;
    changes.push({
      name: row.name,
      previous,
      limit,
      line,
      before,
      after:
        before.slice(0, column) + limit + before.slice(column + end - start),
      start,
      end,
    });
  }
  let rewritten = source;
  for (const change of [...changes].sort((a, b) => b.start - a.start))
    rewritten =
      rewritten.slice(0, change.start) +
      change.limit +
      rewritten.slice(change.end);
  return { source: rewritten, changes };
}
