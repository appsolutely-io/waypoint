import { describe, expect, it } from "vitest";
import { canonicalJson, sameJson } from "../../src/core/same-json";

describe("content comparison of JSON values", () => {
  it("SJ-1 object key order is ignored at any depth; values, array order and string bytes count", () => {
    const first = {
      id: "p",
      plan: {
        steps: [{ request: { method: "PATCH", body: '{"a":1,"b":2}' } }],
      },
      tags: ["x", "y"],
    };
    const reordered = {
      tags: ["x", "y"],
      plan: {
        steps: [{ request: { body: '{"a":1,"b":2}', method: "PATCH" } }],
      },
      id: "p",
    };
    expect(sameJson(first, reordered)).toBe(true);
    expect(canonicalJson(first)).toBe(canonicalJson(reordered));
    expect(sameJson(first, { ...first, id: "q" })).toBe(false);
    expect(sameJson(first, { ...first, tags: ["y", "x"] })).toBe(false);
    // The same JSON text in another byte order is another string.
    expect(
      sameJson(first, {
        ...first,
        plan: {
          steps: [{ request: { method: "PATCH", body: '{"b":2,"a":1}' } }],
        },
      }),
    ).toBe(false);
  });
  it("SJ-1 a key set to undefined compares as a missing key, the way JSON sends it", () => {
    expect(sameJson({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameJson({ a: 1, b: null }, { a: 1 })).toBe(false);
  });
});
