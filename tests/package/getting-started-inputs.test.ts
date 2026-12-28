import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { guidePath, readGuideTexts } from "../support/getting-started-guide";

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

it("keeps the packed guide declaration probe in the consumer gate", () => {
  const source = readFileSync("scripts/consumer.mjs", "utf8");
  expect(source).toContain('resolve("scripts/guide-types-probe.mts")');
});
