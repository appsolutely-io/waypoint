import type { ScopeSignal } from "./scope";

const visits = new WeakMap<object, () => ScopeSignal>();

export function registerClientVisit(
  client: object,
  current: () => ScopeSignal,
): void {
  visits.set(client, current);
}

export function clientVisit(client: object): ScopeSignal | undefined {
  return visits.get(client)?.();
}
