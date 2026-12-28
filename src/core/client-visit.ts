import type { Problem } from "../protocol/generated";
import type { ScopeSignal } from "./scope";

// Every promise `editMessage` returned, with the problem its call reported,
// if any. A promise that is not here was made by the host.
export const editProblems = new WeakMap<
  Promise<unknown>,
  Problem | undefined
>();

const visits = new WeakMap<
  object,
  { current: () => ScopeSignal; writing: () => ReadonlySet<string> }
>();

export function registerClientVisit(
  client: object,
  current: () => ScopeSignal,
  writing: () => ReadonlySet<string>,
): void {
  visits.set(client, { current, writing });
}

export function clientVisit(client: object): ScopeSignal | undefined {
  return visits.get(client)?.current();
}

export function clientLoadedWriters(
  client: object,
): ReadonlySet<string> | undefined {
  return visits.get(client)?.writing();
}
