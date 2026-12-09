import { it, expect } from "vitest";
import { parseFlow, bindFlow } from "../../src/core/flows";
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
it("a YAML value JSON cannot carry is taken as JSON converts it", async () => {
  const flow = await parseFlow(
    header(
      "  - {name: count, type: number, label: Count, required: false}",
    ).replace("arguments: {n: 1}", "arguments: {n: .inf, list: [.nan]}"),
    ["items.update"],
  );
  expect(flow.steps![0]!.arguments).toEqual({ n: null, list: [null] });
});
it("a parameter named like an Object.prototype member reads only the values given", async () => {
  const document = (parameter: string, step: string) =>
    `---\nformat: "1.0"\nid: fixture/proto\ntitle: Proto\nkind: structured\nparameters:\n  - ${parameter}\nsteps:\n  - operation: items.update\n    arguments: ${step}\ntags: []\n---\n`;
  const optional = await parseFlow(
    document(
      '{name: constructor, type: string, label: C, required: false, default: "d"}',
      '{v: "{{constructor}}"}',
    ),
    ["items.update"],
  );
  expect(bindFlow(optional, {})).toEqual([
    { operation: "items.update", arguments: { v: "d" } },
  ]);
  const required = await parseFlow(
    document(
      "{name: constructor, type: string, label: C, required: true}",
      '{v: "{{constructor}}"}',
    ),
    ["items.update"],
  );
  expect(() => bindFlow(required, {})).toThrow("Missing parameter");
  const placeholder = await parseFlow(
    document(
      "{name: toString, type: string, label: T, required: true}",
      '{v: "{{toString}}"}',
    ),
    ["items.update"],
  );
  expect(bindFlow(placeholder, { toString: "x" })).toEqual([
    { operation: "items.update", arguments: { v: "x" } },
  ]);
  expect(() => bindFlow(placeholder, {})).toThrow("Missing parameter");
});
