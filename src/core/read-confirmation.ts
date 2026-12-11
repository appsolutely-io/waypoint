import type { ConversationReadResult, WaypointClient } from "./client";

type Confirmation = Extract<
  ConversationReadResult,
  { kind: "loaded" | "missing" }
>;
const readers = new WeakMap<WaypointClient, () => Confirmation | undefined>();

export function registerReadConfirmation(
  client: WaypointClient,
  read: () => Confirmation | undefined,
): void {
  readers.set(client, read);
}

export function readConfirmation(
  client: WaypointClient | undefined,
): Confirmation | undefined {
  return client ? readers.get(client)?.() : undefined;
}
