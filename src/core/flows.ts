import type { Flow } from "../protocol/generated";
const PLACEHOLDER = /\{\{[^}]+\}\}/;
const WHOLE_PLACEHOLDER = /^\{\{([^}]+)\}\}$/;
// A parameter's value has the parameter's type; a number is also finite,
// which a YAML document (`.inf`, `.nan`) or a caller can break.
const isValueOf = (type: string, value: unknown) =>
  typeof value === type && (type !== "number" || Number.isFinite(value));
// Binding replaces only a string that is exactly one placeholder, and
// never a key, so any other use of one would be sent unchanged.
function checkReferences(value: unknown, names: ReadonlySet<string>): void {
  if (typeof value === "string") {
    if (!PLACEHOLDER.test(value)) return;
    const whole = WHOLE_PLACEHOLDER.exec(value);
    if (!whole) throw new Error("Unsupported placeholder");
    if (!names.has(whole[1]!)) throw new Error("Unknown parameter");
  } else if (Array.isArray(value))
    for (const item of value) checkReferences(item, names);
  else if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      if (PLACEHOLDER.test(key)) throw new Error("Unsupported placeholder");
      checkReferences(item, names);
    }
}
// Key order carries no meaning in a document, so its text sorts keys.
const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [
              key,
              canonical((value as Record<string, unknown>)[key]),
            ]),
        )
      : value;
// A document's text for comparing two documents by content; one nested too
// deeply to write out is invalid data.
function flowText(value: unknown): string {
  try {
    return JSON.stringify(canonical(value));
  } catch (error) {
    if (error instanceof RangeError) throw new Error("Invalid flow data");
    throw error;
  }
}
// The text of a reviewed document from outside the client, read as JSON
// data as a loaded document is taken, so the two compare by the same
// rules; one that cannot be serialised is invalid data.
export function reviewedText(value: unknown): string {
  let data: unknown;
  try {
    // A function or symbol writes nothing.
    data = JSON.parse(JSON.stringify(value) ?? "") as unknown;
  } catch {
    throw new Error("Invalid flow data");
  }
  return flowText(data);
}
// A document is taken once as JSON data: what JSON converts (non-finite
// numbers, undefined, functions, `toJSON`) is converted here, and one it
// cannot serialise, or nests too deeply to check or compare, is refused.
// The client then uses only this copy and its text, so what is reviewed
// and what runs are the same data.
export function takeFlow(
  value: unknown,
  operations: readonly string[],
): { document: Flow; text: string } {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    // A cycle, a BigInt, or a getter or `toJSON` that throws.
    throw new Error("Invalid flow data");
  }
  // A function or symbol writes nothing; nothing at all is no document.
  if (text === undefined && value !== undefined)
    throw new Error("Invalid flow data");
  try {
    const document = validateFlowDocument(
      text === undefined ? undefined : (JSON.parse(text) as unknown),
      operations,
    );
    return { document, text: flowText(document) };
  } catch (error) {
    // Nesting too deep for the stack; any other failure keeps its message.
    if (error instanceof RangeError) throw new Error("Invalid flow data");
    throw error;
  }
}
export const takeFlowDocument = (
  value: unknown,
  operations: readonly string[],
): Flow => takeFlow(value, operations).document;
export async function parseFlow(
  source: string,
  operations: readonly string[],
): Promise<Flow> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(source);
  if (!match) throw new Error("Invalid flow frontmatter");
  const { loadFrontmatter } = await import("./flow-parser");
  const value = loadFrontmatter(match[1]!);
  return takeFlowDocument(
    typeof value === "object" && value !== null
      ? { ...value, body: match[2] ?? "" }
      : value,
    operations,
  );
}
export function validateFlowDocument(
  value: unknown,
  operations: readonly string[],
): Flow {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Invalid flow");
  const flow = value as Flow;
  if (
    flow.format !== "1.0" ||
    typeof flow.id !== "string" ||
    !flow.id ||
    typeof flow.title !== "string" ||
    !flow.title ||
    !["prompt", "structured"].includes(flow.kind) ||
    !Array.isArray(flow.parameters) ||
    !Array.isArray(flow.tags) ||
    !flow.tags.every((tag) => typeof tag === "string" && tag !== "") ||
    typeof flow.body !== "string"
  )
    throw new Error("Invalid flow");
  const names = new Set<string>();
  for (const parameter of flow.parameters) {
    if (
      !parameter ||
      typeof parameter.name !== "string" ||
      !parameter.name ||
      names.has(parameter.name) ||
      !["string", "number", "boolean"].includes(parameter.type) ||
      typeof parameter.required !== "boolean" ||
      typeof parameter.label !== "string" ||
      !parameter.label ||
      (parameter.default !== undefined &&
        !isValueOf(parameter.type, parameter.default))
    )
      throw new Error("Invalid flow parameter");
    names.add(parameter.name);
  }
  if (flow.kind === "structured") {
    if (!Array.isArray(flow.steps) || !flow.steps.length)
      throw new Error("Invalid flow steps");
    for (const step of flow.steps) {
      if (
        !step ||
        !operations.includes(step.operation) ||
        typeof step.arguments !== "object" ||
        step.arguments === null ||
        Array.isArray(step.arguments)
      )
        throw new Error("Unknown operation");
      checkReferences(step.arguments, names);
    }
  } else if (flow.steps !== undefined)
    throw new Error("Prompt cannot contain steps");
  return flow;
}
// A run's values as checked against its document: each parameter's own
// given value (a name like `constructor` is no value), its default only
// when none is given, refused when missing or mistyped (a given null is
// mistyped, never the default). Binding and the values the host receives
// both come from here.
export function flowValues(
  flow: Flow,
  values: Record<string, unknown>,
): Record<string, unknown> {
  const checked: Record<string, unknown> = Object.create(null);
  for (const parameter of flow.parameters) {
    const given = Object.hasOwn(values, parameter.name)
      ? values[parameter.name]
      : undefined;
    const value = given === undefined ? parameter.default : given;
    if (value === undefined && parameter.required)
      throw new Error("Missing parameter");
    if (value !== undefined && !isValueOf(parameter.type, value))
      throw new Error("Invalid parameter type");
    if (value !== undefined) checked[parameter.name] = value;
  }
  return checked;
}
// A run's values with no document to check them against: their own
// properties as JSON data, in a copy of the host's own.
export function ownValues(
  values: Record<string, unknown>,
): Record<string, unknown> {
  try {
    return JSON.parse(
      JSON.stringify(Object.fromEntries(Object.entries(values))),
    ) as Record<string, unknown>;
  } catch {
    throw new Error("Invalid parameter type");
  }
}
export function bindFlow(
  flow: Flow,
  values: Record<string, unknown>,
): { operation: string; arguments: Record<string, unknown> }[] {
  const resolved = flowValues(flow, values);
  const bind = (value: unknown): unknown => {
    if (typeof value === "string") {
      const reference = WHOLE_PLACEHOLDER.exec(value);
      return reference ? resolved[reference[1]!] : value;
    }
    if (Array.isArray(value)) return value.map(bind);
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([key, val]) => [key, bind(val)]),
      );
    return value;
  };
  return (flow.steps ?? []).map((step) => ({
    operation: step.operation,
    arguments: bind(step.arguments) as Record<string, unknown>,
  }));
}
