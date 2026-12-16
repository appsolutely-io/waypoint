import type { ScopeSignal } from "./scope";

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
