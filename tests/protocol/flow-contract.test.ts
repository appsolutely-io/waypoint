// One contract for a saved request's document: schema.json and the
// runtime's `validateFlowDocument` give the same verdict for every rule a
// JSON Schema can state, and the schema names the rules only the runtime
// checks.
import { describe, expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020.js";
import schema from "../../src/protocol/schema.json";
import { validateFlowDocument } from "../../src/core/flows";

const ajv = new Ajv2020({ strict: false });
ajv.addSchema(schema);
const schemaAccepts = (value: unknown) =>
  ajv.getSchema("https://waypoint.example/schema#/$defs/Flow")!(value);
const OPERATIONS = ["items.update"];
const runtimeAccepts = (value: unknown) => {
  try {
    validateFlowDocument(structuredClone(value), OPERATIONS);
    return true;
  } catch {
    return false;
  }
};

const title = {
  name: "title",
  type: "string",
  label: "Title",
  required: true,
};
const prompt = {
  format: "1.0",
  id: "flow-a",
  title: "Rename",
  kind: "prompt",
  parameters: [title],
  tags: ["items"],
  body: "Rename to {{title}}",
};
const structured = (args: unknown, parameters: unknown[] = [title]) => ({
  ...prompt,
  kind: "structured",
  parameters,
  steps: [{ operation: "items.update", arguments: args }],
});
const withParameter = (base: object, parameter: object) => ({
  ...base,
  parameters: [parameter],
});
const count = {
  name: "count",
  type: "number",
  label: "Count",
  required: false,
};
const flag = { name: "flag", type: "boolean", label: "Flag", required: false };

describe("schema.json and the runtime agree on a saved request's document", () => {
  const corpus: [string, unknown, boolean][] = [
    ["a valid prompt", prompt, true],
    ["a valid structured request", structured({ title: "{{title}}" }), true],
    ["an empty label", withParameter(prompt, { ...title, label: "" }), false],
    ["an empty tag", { ...prompt, tags: [""] }, false],
    [
      "a number parameter whose default is a string",
      withParameter(prompt, { ...count, default: "2" }),
      false,
    ],
    [
      "a number parameter whose default is a string, structured",
      structured({ n: 1 }, [{ ...count, default: "2" }]),
      false,
    ],
    [
      "a string parameter whose default is a number",
      withParameter(prompt, { ...title, required: false, default: 2 }),
      false,
    ],
    [
      "a boolean parameter whose default is a string",
      withParameter(prompt, { ...flag, default: "true" }),
      false,
    ],
    [
      "parameters whose defaults have their own types",
      {
        ...prompt,
        parameters: [
          { ...title, required: false, default: "x" },
          { ...count, default: 2 },
          { ...flag, default: false },
        ],
      },
      true,
    ],
    [
      "a structured request with no steps",
      { ...structured({}), steps: [] },
      false,
    ],
    [
      "a prompt with steps",
      { ...prompt, steps: [{ operation: "items.update", arguments: {} }] },
      false,
    ],
    ["another format", { ...prompt, format: "1.1" }, false],
    ["an empty id", { ...prompt, id: "" }, false],
    [
      "an empty parameter name",
      withParameter(prompt, { ...title, name: "" }),
      false,
    ],
    [
      "a placeholder inside a longer string",
      structured({ title: "Prefix {{title}}" }),
      false,
    ],
    [
      "a placeholder inside a longer string in an array",
      structured({ titles: ["x {{title}}"] }),
      false,
    ],
    ["a placeholder in a key", structured({ "{{title}}": 1 }), false],
    [
      "a whole-value placeholder nested in arrays and objects",
      structured({ title: "{{title}}", nested: [{ value: "{{title}}" }] }),
      true,
    ],
  ];
  it.each(corpus)(
    "the runtime and the schema give %s the same verdict",
    (_, value, valid) => {
      expect(runtimeAccepts(value), "runtime").toBe(valid);
      expect(schemaAccepts(value), "schema").toBe(valid);
    },
  );
});

describe("rules only the runtime checks are named in the schema", () => {
  const corpus: [string, unknown][] = [
    ["duplicate parameter names", { ...prompt, parameters: [title, title] }],
    ["a placeholder naming no parameter", structured({ title: "{{x}}" })],
    [
      "a placeholder with spaces inside its braces",
      structured({ title: "{{ title }}" }),
    ],
    [
      "an operation the host does not allow",
      {
        ...structured({ title: "{{title}}" }),
        steps: [{ operation: "items.delete", arguments: {} }],
      },
    ],
  ];
  it.each(corpus)(
    "%s: the runtime refuses it, the schema cannot",
    (_, value) => {
      expect(runtimeAccepts(value)).toBe(false);
      expect(schemaAccepts(value)).toBe(true);
    },
  );
  it("the schema's comment names each of those rules", () => {
    const comment = (schema.$defs.Flow as { $comment?: string }).$comment;
    expect(comment).toContain("parameter names are unique");
    expect(comment).toContain("names a declared parameter");
    expect(comment).toContain("flowOperations");
  });
});
