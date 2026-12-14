// The client a renderer reads: from the argument, else from the provider.
// React only, with nothing that needs a DOM, so the plan and card hooks
// work under any renderer (React Native included).
import {
  createContext,
  useContext,
  useCallback,
  useInsertionEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { ClientSnapshot, WaypointClient } from "../core/client";
import type { Message } from "../protocol/generated";

/** The provider's client; set by `WaypointProvider` (internal). */
export const ClientContext = createContext<WaypointClient | null>(null);

/** The client from the argument or the provider (internal). */
export function clientOf(client?: WaypointClient): WaypointClient {
  const inherited = useContext(ClientContext);
  const store = client ?? inherited;
  if (!store) throw new Error("A client is required");
  return store;
}

export function useWaypointSnapshot(client?: WaypointClient): ClientSnapshot {
  const store = clientOf(client);
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}

/**
 * Part of the client's snapshot: the component renders again only when the
 * selected value changes, by `isEqual` (`Object.is` unless given), not on
 * every change to the snapshot, such as each delta of a reply.
 */
export function useWaypointSelector<T>(
  selector: (snapshot: ClientSnapshot) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
  client?: WaypointClient,
): T {
  const store = clientOf(client);
  const kept = useRef<{
    snapshot: ClientSnapshot;
    selector: (snapshot: ClientSnapshot) => T;
    value: T;
  }>(undefined);
  const select = () => {
    const snapshot = store.getSnapshot();
    const was = kept.current;
    if (was && was.snapshot === snapshot && was.selector === selector)
      return was.value;
    const value = selector(snapshot);
    // An equal value keeps its identity, so nothing renders for it.
    if (was && isEqual(was.value, value)) {
      kept.current = { snapshot, selector, value: was.value };
      return was.value;
    }
    kept.current = { snapshot, selector, value };
    return value;
  };
  return useSyncExternalStore(store.subscribe, select, select);
}

// Each list of messages indexed by id once, however many components look
// a message up in it.
const indexes = new WeakMap<readonly Message[], Map<string, Message>>();
function messageIn(messages: readonly Message[], id: string) {
  let index = indexes.get(messages);
  if (!index) {
    index = new Map(messages.map((message) => [message.id, message]));
    indexes.set(messages, index);
  }
  return index.get(id);
}

/**
 * One message of the conversation shown: the component renders again only
 * when that message changes (a delta into it, a new status), so a list can
 * give each row its own subscription.
 */
export function useWaypointMessage(
  messageId: string,
  client?: WaypointClient,
): Message | undefined {
  return useWaypointSelector(
    (snapshot) =>
      snapshot.conversation
        ? messageIn(snapshot.conversation.messages, messageId)
        : undefined,
    Object.is,
    client,
  );
}

/** Whether two objects hold the same values, key by key (internal). */
export function shallowEqual<T extends object>(a: T, b: T): boolean {
  const keys = Object.keys(a) as (keyof T)[];
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.is(a[key], b[key]))
  );
}

/**
 * A period of a client: from the render that shows it until another client
 * is committed in its place, even when the same client returns later.
 */
export type Period = { client: WaypointClient; line: { current?: Period } };
/** The provider's period (internal). */
export const PeriodContext = createContext<Period | null>(null);

/**
 * `make(owner)` once for each `owner`, kept while the owner is the same.
 * For the provider's client the owner is its period, which `make` gets.
 * The value is state, which React does not drop; a memo is only a hint and
 * its cache may be discarded.
 */
export function useOwnedValue<T>(
  owner: unknown,
  make: (owner: unknown) => T,
): T {
  const period = useContext(PeriodContext);
  if (period?.client === owner) owner = period;
  const [kept, setKept] = useState(() => ({ owner, value: make(owner) }));
  let shown = kept;
  if (kept.owner !== owner) {
    shown = { owner, value: make(owner) };
    setKept(shown);
  }
  return shown.value;
}

/**
 * The period a client is shown in: the provider's, or for a client of its
 * own, this component's. Unmounting replaces nothing, so what a host kept
 * still acts until another client is committed.
 */
export function usePeriod(client: WaypointClient): Period {
  const line = useRef<Period>(undefined);
  const shown = useOwnedValue(client, (owner) =>
    owner === client ? { client, line } : (owner as Period),
  );
  useInsertionEffect(() => {
    line.current = shown;
  });
  return shown;
}

/**
 * Whether work begun in a period has lost it to another client. A line
 * that has committed no period yet replaces nothing.
 */
export const isReplaced = (period: Period) =>
  (period.line.current ?? period) !== period;

type OwnedState<T> = [T, Dispatch<SetStateAction<T>>];
export function useOwnedState<T>(owner: object): OwnedState<T | undefined>;
export function useOwnedState<T>(
  owner: object,
  initial: T | (() => T),
): OwnedState<T>;
export function useOwnedState<T>(
  owner: object,
  initial?: T | (() => T),
): OwnedState<T | undefined> {
  const token = useOwnedValue(owner, () => ({}));
  const make = () => ({
    owner: token,
    value: typeof initial === "function" ? (initial as () => T)() : initial,
  });
  const [kept, setKept] = useState(make);
  let shown = kept;
  if (kept.owner !== token) {
    shown = make();
    setKept(shown);
  }
  const set: Dispatch<SetStateAction<T | undefined>> = useCallback(
    (update) =>
      setKept((current) =>
        current.owner !== token
          ? current
          : {
              owner: token,
              value:
                typeof update === "function"
                  ? (update as (value: T | undefined) => T | undefined)(
                      current.value,
                    )
                  : update,
            },
      ),
    [token],
  );
  return [shown.value, set];
}
