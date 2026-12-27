import type { WaypointClient } from "../core/client";
import type { Problem } from "../protocol/generated";

export interface MessageEdit {
  text: string;
  generation: object;
  pending?: boolean;
  failure?: Problem;
}

function createEdits(client: WaypointClient) {
  const entries = new Map<string, MessageEdit>();
  const listeners = new Set<() => void>();
  let shownProblem: Problem | undefined;
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const unsubscribe = client.subscribe(() => {
    if (shownProblem && client.getSnapshot().problem !== shownProblem) {
      shownProblem = undefined;
      notify();
    }
  });
  client.signal?.addEventListener(
    "abort",
    () => {
      unsubscribe();
      entries.clear();
      shownProblem = undefined;
      notify();
    },
    { once: true },
  );
  return {
    shownProblem: () => shownProblem,
    showProblem(problem: Problem) {
      if (
        !client.signal?.aborted &&
        client.getSnapshot().problem === problem &&
        shownProblem !== problem
      ) {
        shownProblem = problem;
        notify();
      }
    },
    get: (key: string) => entries.get(key),
    set(key: string, value: MessageEdit | undefined) {
      if (client.signal?.aborted) return;
      if (value) entries.set(key, value);
      else entries.delete(key);
      notify();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const clients = new WeakMap<WaypointClient, ReturnType<typeof createEdits>>();
export function messageEdits(
  client: WaypointClient,
): ReturnType<typeof createEdits> {
  let edits = clients.get(client);
  if (!edits) {
    edits = createEdits(client);
    clients.set(client, edits);
  }
  return edits;
}
