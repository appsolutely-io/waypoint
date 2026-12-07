// @vitest-environment jsdom
import { it, expect, describe, beforeEach, afterEach, vi } from "vitest";
import {
  defineSkinContract,
  defineFormFillContract,
  defineWidgetContract,
  defineOverrideContract,
  defineAccessibilityContract,
} from "../../src/testing/index";
const suite = {
  test: it,
  assert: {
    equal: (a: unknown, b: unknown) => expect(a).toEqual(b),
    ok: (a: unknown) => expect(a).toBeTruthy(),
  },
};
defineSkinContract(suite);
defineOverrideContract(suite);
defineAccessibilityContract(suite);

defineWidgetContract(suite);

defineFormFillContract(suite);
describe("with only Date faked", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  defineSkinContract(suite);
});
