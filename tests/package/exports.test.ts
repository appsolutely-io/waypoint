import { it, expect } from "vitest";
import { readFileSync } from "node:fs";
import pkg from "../../package.json";
it("public entry points are explicit and every peer is optional", () => {
  expect(Object.keys(pkg.exports).sort()).toEqual(
    [
      ".",
      "./browser",
      "./react",
      "./hooks",
      "./messages",
      "./messages/en",
      "./messages/zh-Hans",
      "./skin-default",
      "./skin-antd",
      "./testing",
      "./schema.json",
      "./styles.css",
    ].sort(),
  );
  expect(pkg.sideEffects).toEqual(["*.css"]);
  for (const name of Object.keys(pkg.peerDependencies))
    expect(
      pkg.peerDependenciesMeta[name as keyof typeof pkg.peerDependenciesMeta]
        .optional,
    ).toBe(true);
  expect(
    Object.keys(pkg.scripts).filter((name) =>
      ["install", "prepare", "postinstall", "preinstall"].includes(name),
    ),
  ).toEqual([]);
});
it("browser exports select declarations for each module system", () => {
  expect(pkg.exports["./browser"]).toEqual({
    import: {
      types: "./dist/browser/index.d.ts",
      default: "./dist/browser/index.js",
    },
    require: {
      types: "./dist/browser/index.d.cts",
      default: "./dist/browser/index.cjs",
    },
  });
  for (const condition of Object.values(pkg.exports["./browser"]))
    expect(Object.keys(condition)).toEqual(["types", "default"]);
});
it("browser is an explicit build entry", () => {
  const entries = JSON.parse(
    readFileSync("scripts/build-entries.json", "utf8"),
  );
  expect(entries["browser/index"]).toBe("src/browser/index.ts");
});
it("browser has a recorded runtime export contract", () => {
  const runtime = JSON.parse(readFileSync("etc/runtime-exports.json", "utf8"));
  expect(runtime["./browser"]).toEqual([
    "createBrowserHttp",
    "createBrowserPlatform",
    "createBrowserStorage",
  ]);
});
it("tokens and responsive rules are scoped to an instance container", () => {
  const css = readFileSync("src/react/styles.css", "utf8");
  expect(css).not.toContain(":root");
  // Layout follows the chat's container, never the viewport: no media query
  // reads a size. Pointer and motion preferences are not layout.
  const media = css.match(/@media[^{]*/g) ?? [];
  expect(
    media.filter((query) => /width|height|aspect-ratio/.test(query)),
  ).toEqual([]);
  expect(media.map((query) => query.trim()).sort()).toEqual([
    "@media (forced-colors: active)",
    "@media (pointer: coarse)",
    "@media (prefers-reduced-motion: reduce)",
  ]);
  expect(css).toContain("@container");
  expect(css).toContain("margin-inline-end");
});
