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
// A document is JSON data: no non-finite number, undefined, function,
// symbol, BigInt, object other than a plain one or an array, array hole or
// cycle. Its JSON copy and JSON comparison are then exact.
function checkJsonData(value: unknown, ancestors = new Set<object>()): void {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (typeof value !== "object" || ancestors.has(value))
    throw new Error("Invalid flow data");
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value) as object | null;
  if (
    (!array &&
      prototype !== null &&
      Object.getPrototypeOf(prototype) !== null) ||
    Object.getOwnPropertySymbols(value).length
  )
    throw new Error("Invalid flow data");
  ancestors.add(value);
  if (array)
    for (let index = 0; index < value.length; index++) {
      if (!(index in value)) throw new Error("Invalid flow data");
      checkJsonData(value[index], ancestors);
    }
  else for (const item of Object.values(value)) checkJsonData(item, ancestors);
  ancestors.delete(value);
}
export async function parseFlow(
  source: string,
  operations: readonly string[],
): Promise<Flow> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(source);
  if (!match) throw new Error("Invalid flow frontmatter");
  const { loadFrontmatter } = await import("./flow-parser");
  const value = loadFrontmatter(match[1]!);
  return validateFlowDocument(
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
  checkJsonData(flow);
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
export function bindFlow(
  flow: Flow,
  values: Record<string, unknown>,
): { operation: string; arguments: Record<string, unknown> }[] {
  const resolved: Record<string, unknown> = Object.create(null);
  for (const parameter of flow.parameters) {
    const value = values[parameter.name] ?? parameter.default;
    if (value === undefined && parameter.required)
      throw new Error("Missing parameter");
    if (value !== undefined && !isValueOf(parameter.type, value))
      throw new Error("Invalid parameter type");
    resolved[parameter.name] = value;
  }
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
