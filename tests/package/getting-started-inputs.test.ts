import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  extractGuide,
  guideBlocks,
  guideDependencyManifests,
  guidePath,
  readGuideTexts,
} from "../support/getting-started-guide";

const guide = (): string => readFileSync(guidePath, "utf8");

it("reads new message and reply values from their prose context", () => {
  const original = guide();
  const before = readGuideTexts(original);
  const changed = original.replaceAll(before.message, "Different greeting");
  const actual = readGuideTexts(changed);
  expect(actual.message).toBe("Different greeting");
  expect(actual.echo).toBe(
    before.echo.replace(before.message, "Different greeting"),
  );
  expect(actual.reply).toBe(
    before.reply.replace(before.message, "Different greeting"),
  );
});

it("rejects contradictory send instructions on a copy", () => {
  const source = guide();
  const text = readGuideTexts(source);
  const changed = source.replace(
    `Type \`${text.message}\``,
    "Type `Different greeting`",
  );
  expect(changed).not.toBe(source);
  expect(() => readGuideTexts(changed)).toThrow(
    "Guide send instructions agree",
  );
});

it.each([
  { name: "empty state", pattern: /You should see “[^”]+”\./ },
  {
    name: "send instruction",
    pattern: /Type `[^`]+` in \*\*Message\*\*,[^\n]+/,
  },
  {
    name: "replacement reply",
    pattern: /Run `node getting-started\/start\.mjs` again,[^\n]+/,
  },
])(
  "does not accept $name text hidden in an HTML comment",
  ({ name, pattern }) => {
    const source = guide();
    const match = pattern.exec(source);
    expect(match).not.toBeNull();
    const changed = source.replace(match![0], "") + `\n<!-- ${match![0]} -->\n`;
    expect(() => readGuideTexts(changed)).toThrow(`Guide prose: ${name}`);
  },
);

it.each(["npm i", "npm add", "  npm install"])(
  "rejects unsupported setup command %s on a copy",
  (command) => {
    const setup = extractGuide(guide()).get("setup")!;
    const changed = setup.replace("npm install", command);
    expect(() => guideDependencyManifests(changed)).toThrow(
      "Unsupported guide install command",
    );
  },
);

it("checks the requested installed major on a setup copy", () => {
  const setup = extractGuide(guide()).get("setup")!;
  const installed = JSON.parse(
    readFileSync("node_modules/vite/package.json", "utf8"),
  ) as { version: string };
  const major = Number(installed.version.split(".")[0]);
  const changed = setup.replace(/vite@\d+/, `vite@${major + 1}`);
  expect(changed).not.toBe(setup);
  expect(() => guideDependencyManifests(changed)).toThrow(
    "Installed guide major does not match: vite",
  );
});

it.each(guideBlocks)(
  "accepts trailing whitespace after the %s label",
  (label) => {
    const source = guide();
    const pattern = new RegExp(
      "(```[^\\n]+ " + label.replaceAll(".", "\\.") + ")\\n",
    );
    const changed = source.replace(pattern, "$1   \n");
    expect(changed).not.toBe(source);
    expect([...extractGuide(changed)]).toEqual([...extractGuide(source)]);
  },
);

it("keeps the packed guide declaration probe in the consumer gate", () => {
  const source = readFileSync("scripts/consumer.mjs", "utf8");
  expect(source).toContain('resolve("scripts/guide-types-probe.mts")');
});
