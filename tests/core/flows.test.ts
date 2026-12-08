import { it, expect } from "vitest";
import {
  parseFlow,
  bindFlow,
  validateFlowDocument,
} from "../../src/core/flows";
it("parses structured parameters and rejects unknown operations, refs and unsafe documents", async () => {
  const source =
    '---\nformat: "1.0"\nid: fixture/rename\ntitle: Rename\nkind: structured\nparameters:\n  - {name: title, type: string, label: Title, required: true}\nsteps:\n  - operation: items.update\n    arguments: {title: "{{title}}"}\ntags: []\n---\nDescription';
  const flow = await parseFlow(source, ["items.update"]);
  expect(bindFlow(flow, { title: "New" })).toEqual([
    { operation: "items.update", arguments: { title: "New" } },
  ]);
  expect(() => bindFlow(flow, {})).toThrow();
  await expect(parseFlow(source, ["other"])).rejects.toThrow();
  await expect(
    parseFlow(source.replace("{{title}}", "{{missing}}"), ["items.update"]),
  ).rejects.toThrow();
});
it("refuses duplicate keys, aliases and executable tags", async () => {
  for (const header of [
    'format: "1.0"\nid: example/a\nid: example/b',
    'format: "1.0"\nid: &ref example/a\ntitle: *ref',
    'format: "1.0"\nid: !!js/function function(){}',
  ])
    await expect(
      parseFlow(`---\n${header}\n---\nPrompt`, []),
    ).rejects.toThrow();
});
const header = (parameters: string) =>
  `---\nformat: "1.0"\nid: fixture/rename\ntitle: Rename\nkind: structured\nparameters:\n${parameters}\nsteps:\n  - operation: items.update\n    arguments: {n: 1}\ntags: []\n---\nDescription`;
it("CK-FL9 a number default that is not finite is refused", async () => {
  for (const value of [".inf", "-.inf", ".nan"])
    await expect(
      parseFlow(
        header(
          `  - {name: count, type: number, label: Count, required: false, default: ${value}}`,
        ),
        ["items.update"],
      ),
      value,
    ).rejects.toThrow("Invalid flow parameter");
});
it("CK-FL10 a placeholder inside a longer string or in a key is refused", async () => {
  for (const args of [
    '{title: "Prefix {{title}}"}',
    '{"{{title}}": 1}',
    '{title: "{{title}}{{title}}"}',
    '{titles: ["x {{title}}"]}',
  ])
    await expect(
      parseFlow(
        `---\nformat: "1.0"\nid: fixture/rename\ntitle: Rename\nkind: structured\nparameters:\n  - {name: title, type: string, label: Title, required: true}\nsteps:\n  - operation: items.update\n    arguments: ${args}\ntags: []\n---\n`,
        ["items.update"],
      ),
      args,
    ).rejects.toThrow("Unsupported placeholder");
});
it("CK-FL10b a whole-value placeholder takes its parameter's own type; a prompt body is never expanded", async () => {
  const flow = await parseFlow(
    '---\nformat: "1.0"\nid: fixture/count\ntitle: Count\nkind: structured\nparameters:\n  - {name: count, type: number, label: Count, required: true}\nsteps:\n  - operation: items.update\n    arguments: {n: "{{count}}", nested: ["{{count}}"]}\ntags: []\n---\n',
    ["items.update"],
  );
  expect(bindFlow(flow, { count: 3 })).toEqual([
    { operation: "items.update", arguments: { n: 3, nested: [3] } },
  ]);
  const prompt = await parseFlow(
    '---\nformat: "1.0"\nid: fixture/hi\ntitle: Hi\nkind: prompt\nparameters:\n  - {name: count, type: number, label: Count, required: true}\ntags: []\n---\nHi {{count}}',
    [],
  );
  expect(prompt.body).toBe("Hi {{count}}");
});
it("CK-FL11 a number value that is not finite is refused at binding", async () => {
  const flow = await parseFlow(
    header("  - {name: count, type: number, label: Count, required: true}"),
    ["items.update"],
  );
  for (const count of [NaN, Infinity, -Infinity])
    expect(() => bindFlow(flow, { count }), String(count)).toThrow(
      "Invalid parameter type",
    );
});
it("CK-FL11b another format and a non-boolean required are refused", async () => {
  await expect(
    parseFlow(
      header(
        "  - {name: count, type: number, label: Count, required: true}",
      ).replace('format: "1.0"', 'format: "2.0"'),
      ["items.update"],
    ),
  ).rejects.toThrow("Invalid flow");
  await expect(
    parseFlow(
      header("  - {name: count, type: number, label: Count, required: yes}"),
      ["items.update"],
    ),
  ).rejects.toThrow("Invalid flow parameter");
});
// A structured document whose one step has these arguments.
const withArguments = (args: unknown): unknown => ({
  format: "1.0",
  id: "fixture/rename",
  title: "Rename",
  kind: "structured",
  parameters: [],
  steps: [{ operation: "items.update", arguments: args }],
  tags: [],
  body: "",
});
it("a document that is not JSON data is refused, from YAML or from a loader", async () => {
  for (const value of [".inf", "-.inf", ".nan"])
    await expect(
      parseFlow(
        header(
          "  - {name: count, type: number, label: Count, required: false}",
        ).replace("arguments: {n: 1}", `arguments: {n: ${value}}`),
        ["items.update"],
      ),
      value,
    ).rejects.toThrow("Invalid flow data");
  class Box {
    n = 1;
  }
  const cycle: Record<string, unknown> = { n: 1 };
  cycle.self = cycle;
  const nested: unknown[] = [];
  nested.push({ back: nested });
  const cases: [string, unknown][] = [
    ["Infinity", withArguments({ n: Infinity })],
    ["NaN", withArguments({ n: [NaN] })],
    ["function", withArguments({ run: () => 1 })],
    ["Date", withArguments({ at: new Date(0) })],
    ["Map", withArguments({ map: new Map() })],
    ["class instance", withArguments({ box: new Box() })],
    ["cycle", withArguments(cycle)],
    ["cycle through an array", withArguments({ list: nested })],
    ["undefined", withArguments({ n: undefined })],
    ["symbol", withArguments({ s: Symbol("s") })],
    ["symbol key", withArguments({ [Symbol("k")]: 1 })],
    ["BigInt", withArguments({ n: BigInt(1) })],
    ["array hole", withArguments({ list: new Array(1) })],
    [
      "undefined outside the steps",
      { ...(withArguments({ n: 1 }) as object), extra: undefined },
    ],
  ];
  for (const [name, document] of cases)
    expect(
      () => validateFlowDocument(document, ["items.update"]),
      name,
    ).toThrow("Invalid flow data");
});
it("an ordinary JSON document still passes, shared values included", () => {
  const shared = { a: 1 };
  const document = withArguments({
    text: "x",
    n: -2.5,
    ok: false,
    none: null,
    list: [1, "a", [true]],
    nested: { deep: { v: 0 } },
    first: shared,
    second: shared,
    bare: Object.create(null) as object,
  });
  expect(validateFlowDocument(document, ["items.update"])).toBe(document);
  expect(JSON.parse(JSON.stringify(document))).toEqual(document);
});
