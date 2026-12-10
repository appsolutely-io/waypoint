// The form session acts on the suggestion, request and field it is told
// about, and refuses names it cannot tell apart.
import { describe, expect, it } from "vitest";
import { createFormSession } from "../../src/core/form-session";
import type { FormField } from "../../src/core/form-fill";

const valid = { status: "valid" as const, messages: [] };
const low = (name: string, value: unknown = ""): FormField => ({
  name,
  label: name,
  tier: "low",
  value,
});
const sessionOf = (fields: FormField[]) => {
  let serial = 0;
  return createFormSession({ fields, ids: () => `fill-${++serial}` });
};

describe("field names are unique across tiers", () => {
  it("a sensitive field followed by a low field of the same name is refused", () => {
    expect(() =>
      sessionOf([{ ...low("a"), tier: "sensitive" }, low("a")]),
    ).toThrow("Duplicate field");
  });
  it("two sensitive fields of the same name are refused", () => {
    expect(() =>
      sessionOf([
        { ...low("a"), tier: "sensitive" },
        { ...low("a"), tier: "sensitive" },
      ]),
    ).toThrow("Duplicate field");
  });
  it("a low field followed by a field of the same name is refused", () => {
    expect(() =>
      sessionOf([low("a"), { ...low("a"), tier: "human-only" }]),
    ).toThrow("Duplicate field");
  });
});

describe("the target field", () => {
  it("a declared field with an empty name is refused", () => {
    expect(() => sessionOf([low("title"), low("")])).toThrow(
      "Empty field name",
    );
  });
  it("an undeclared empty field name is refused", () => {
    const session = sessionOf([low("title"), low("body")]);
    expect(() => session.begin({ text: "", field: "" })).toThrow(
      "Unknown field",
    );
    expect(session.getSnapshot().pending).toBe(false);
  });
  it("no field means the whole form; a valid field targets it", () => {
    const session = sessionOf([low("title"), low("body")]);
    expect(
      session.begin({ text: "" }).fields.map((field) => field.name),
    ).toEqual(["title", "body"]);
    session.cancel();
    const one = session.begin({ text: "", field: "title" });
    expect(one.fields.map((field) => field.name)).toEqual(["title"]);
    expect(one.field).toBe("title");
  });
});

it("a __proto__ field is in the fill and reverts", () => {
  const session = sessionOf([low("__proto__", "a"), low("title", "b")]);
  const { requestId } = session.begin({ text: "" });
  expect(
    session.receive({
      requestId,
      values: JSON.parse(
        JSON.stringify({
          title: { value: "B", validation: valid },
        }).replace(
          "{",
          `{"__proto__":{"value":"A","validation":${JSON.stringify(valid)}},`,
        ),
      ),
    }),
  ).toBe(true);
  const fills = session.getSnapshot().fills!;
  expect([...fills[0]!.fields].sort()).toEqual(["__proto__", "title"]);
  expect(session.revert(requestId)).toBe(true);
  const fields = session.getSnapshot().fields;
  expect(
    Object.getOwnPropertyDescriptor(fields, "__proto__")?.value.value,
  ).toBe("a");
  expect(fields.title!.value).toBe("b");
});

describe("suggestion actions name the suggestion they act on", () => {
  // Suggestion A at revision r, then (field untouched) suggestion B at r.
  const twoSuggestions = () => {
    const session = sessionOf([low("title")]);
    session.edit("title", "mine");
    const a = session.begin({ text: "" }).requestId;
    session.receive({
      requestId: a,
      values: { title: { value: "A", validation: valid } },
    });
    const revision = session.getSnapshot().fields.title!.revision;
    return { session, a, revision };
  };
  const answer = (
    session: ReturnType<typeof sessionOf>,
    value: string,
    validation: { status: "valid" | "invalid"; messages: string[] } = valid,
  ) => {
    const id = session.begin({ text: "" }).requestId;
    session.receive({
      requestId: id,
      values: { title: { value, validation } },
    });
    return id;
  };
  it("Replace with the shown fill applies it", () => {
    const { session, a, revision } = twoSuggestions();
    expect(session.replace("title", revision, a)).toBe(true);
    expect(session.getSnapshot().fields.title!.value).toBe("A");
    expect(session.getSnapshot().fields.title!.validation).toEqual(valid);
  });
  it("Replace for A does not apply B", () => {
    const { session, a, revision } = twoSuggestions();
    const b = answer(session, "B");
    expect(session.getSnapshot().fields.title!.revision).toBe(revision);
    expect(session.replace("title", revision, a)).toBe(false);
    const draft = session.getSnapshot().fields.title!;
    expect(draft.value).toBe("mine");
    expect(draft.replacement?.fill).toBe(b);
  });
  it("Keep mine for A does not discard B", () => {
    const { session, a } = twoSuggestions();
    const b = answer(session, "B");
    session.cancelReplacement("title", a);
    expect(session.getSnapshot().fields.title!.replacement?.fill).toBe(b);
    session.cancelReplacement("title", b);
    expect(session.getSnapshot().fields.title!.replacement).toBeUndefined();
  });
  it("a stale revision is refused", () => {
    const { session, a, revision } = twoSuggestions();
    // The suggestion is still there, but not for this revision.
    expect(session.replace("title", revision - 1, a)).toBe(false);
    expect(session.getSnapshot().fields.title!.value).toBe("mine");
    session.edit("title", "again");
    expect(session.replace("title", revision, a)).toBe(false);
  });
});

it("the pending request id is published", () => {
  const session = sessionOf([low("title")]);
  expect(session.getSnapshot().request).toBeUndefined();
  const first = session.begin({ text: "" }).requestId;
  expect(session.getSnapshot().request).toBe(first);
  session.receive({
    requestId: first,
    values: { title: { value: "x", validation: valid } },
  });
  expect(session.getSnapshot().request).toBeUndefined();
  const second = session.begin({ text: "" }).requestId;
  expect(session.getSnapshot().request).toBe(second);
  session.cancel();
  expect(session.getSnapshot().request).toBeUndefined();
  const third = session.begin({ text: "" }).requestId;
  session.failRequest("other");
  expect(session.getSnapshot().request).toBe(third);
  session.failRequest(third);
  expect(session.getSnapshot().request).toBeUndefined();
  session.begin({ text: "" });
  session.dispose();
  expect(session.getSnapshot().request).toBeUndefined();
});
