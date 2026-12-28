import { expect, it } from "vitest";
import { readFileSync } from "node:fs";

it("keeps the packed guide declaration probe in the consumer gate", () => {
  const source = readFileSync("scripts/consumer.mjs", "utf8");
  expect(source).toContain('resolve("scripts/guide-types-probe.mts")');
});
