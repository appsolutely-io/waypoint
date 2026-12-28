import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, it } from "vitest";
import {
  extractGuide,
  guideBlocks,
  guidePath,
} from "../support/getting-started-guide";

const guide = (): string => readFileSync(guidePath, "utf8");

it("provides the complete page, server commands and browser persistence", () => {
  const source = guide();
  const blocks = extractGuide(source);
  expect([...blocks.keys()].sort()).toEqual([...guideBlocks].sort());
  expect(blocks.get("main.tsx")).toContain("createBrowserStorage");
  expect(blocks.get("setup")).toContain("@appsolutely-io/waypoint@next");
  expect(source).toContain("newer than `0.2.0-next.4`");
  expect(blocks.get("server")).toContain(
    "node_modules/@appsolutely-io/waypoint/examples/getting-started",
  );
});

it.each(guideBlocks)("rejects removal of the required %s block", (label) => {
  const source = guide();
  const opening = new RegExp(
    "```[^\\n]+ " + label.replaceAll(".", "\\.") + "\\n",
  );
  const match = opening.exec(source);
  expect(match).not.toBeNull();
  const start = match!.index;
  const end = source.indexOf("\n```", start) + "\n```".length;
  expect(end).toBeGreaterThan(start);
  const mutated = source.slice(0, start) + source.slice(end);
  expect(() => extractGuide(mutated)).toThrow(`Missing guide block: ${label}`);
});

it("rejects a broken setup command even when the package name remains", () => {
  const mutated = guide().replace("npm init -y", "npm initialise -y");
  expect(mutated).toContain("npm initialise -y");
  expect(() => extractGuide(mutated)).toThrow("Guide setup commands");
});

it("rejects a duplicate block rather than silently replacing it", () => {
  expect(() =>
    extractGuide(guide() + "\n```tsx main.tsx\nexport {};\n```\n"),
  ).toThrow("Duplicate guide block: main.tsx");
});

it("rejects the documented wrong server path before launching another server", () => {
  const source = guide();
  const correct = "node getting-started/start.mjs";
  expect(source.split(correct).length - 1).toBe(2);
  const mutated = source.replace(correct, "node getting-started/missing.mjs");
  expect(mutated).toContain("node getting-started/missing.mjs");
  expect(() => extractGuide(mutated)).toThrow("getting-started/missing.mjs");
});

it("links the short README entry and only existing guide destinations", () => {
  const readme = readFileSync("README.md", "utf8");
  const entry = readme
    .split("## Get started\n")[1]
    ?.split("## Using the package")[0];
  expect(entry).toContain("docs/getting-started.md");
  expect(entry!.trim().split("\n").length).toBeLessThanOrEqual(6);
  for (const match of guide().matchAll(/\]\(([^)]+)\)/g)) {
    const [target, anchor] = match[1]!.split("#");
    const file = resolve(dirname(guidePath), target!);
    expect(existsSync(file), target).toBe(true);
    if (!anchor) continue;
    const headings = [
      ...readFileSync(file, "utf8").matchAll(/^#+ (.+)$/gm),
    ].map((heading) =>
      heading[1]!
        .toLowerCase()
        .replace(/[^\w -]/g, "")
        .replaceAll(" ", "-"),
    );
    expect(headings, `${target}#${anchor}`).toContain(anchor);
  }
});
