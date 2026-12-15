import { createContext, useContext, useLayoutEffect, useMemo } from "react";
import type { FormSession } from "../core/form-fill";
import type { PopupWork } from "./form-extras";
import { useOwnedState } from "./headless";

export interface PopupGeneration {
  identity?: string | object;
  session: FormSession;
  open: boolean;
  field?: string;
  current: boolean;
  attachment?: object;
  work?: PopupWork;
}
const concurrentAnonymous = new WeakMap<
  Set<PopupGeneration>,
  WeakSet<FormSession>
>();
export const createPopupGenerations = () => {
  const generations = new Set<PopupGeneration>();
  concurrentAnonymous.set(generations, new WeakSet());
  return generations;
};
export const PopupGenerations = createContext<Set<PopupGeneration> | null>(
  null,
);

export function usePopupGeneration(
  session: FormSession,
  open: boolean,
  field?: string,
  instanceKey?: string,
): PopupGeneration {
  const generations = useContext(PopupGenerations)!;
  const identity = instanceKey ?? session;
  const owner = useMemo(
    () => ({}),
    [generations, session, open, field, identity],
  );
  const [entry, setEntry] = useOwnedState<PopupGeneration>(owner, () => ({
    session,
    open,
    field,
    current: true,
  }));
  useLayoutEffect(() => {
    const active = [...generations].filter((item) => item.attachment);
    const anonymous = concurrentAnonymous.get(generations)!;
    if (
      instanceKey === undefined &&
      active.some(
        (item) => item.session === session && typeof item.identity !== "string",
      )
    )
      anonymous.add(session);
    const claimed = active.some((item) => item.identity === identity);
    const owned =
      claimed || (instanceKey === undefined && anonymous.has(session))
        ? owner
        : identity;
    const previous = [...generations].find(
      (item) =>
        item.identity === owned &&
        !item.attachment &&
        item.current &&
        item.session === session &&
        item.open === open &&
        item.field === field &&
        session.getSnapshot().pending,
    );
    const attached = previous ?? entry;
    if (attached !== entry) setEntry(attached);
    attached.identity = owned;
    attached.attachment = {};
    attached.current = true;
    generations.add(attached);
    return () => {
      attached.attachment = undefined;
      queueMicrotask(() => {
        if (attached.attachment) return;
        attached.current = false;
        generations.delete(attached);
        const request = attached.work?.retry.current?.request.requestId;
        const snapshot = session.getSnapshot();
        if (
          snapshot.pending &&
          (request === undefined
            ? ![...generations].some((item) => {
                const other = item.work?.retry.current?.request.requestId;
                return (
                  item.session === session &&
                  other !== undefined &&
                  (snapshot.request === undefined || snapshot.request === other)
                );
              })
            : snapshot.request === undefined || snapshot.request === request)
        )
          session.cancel();
      });
    };
  }, [
    generations,
    session,
    open,
    field,
    entry,
    setEntry,
    identity,
    owner,
    instanceKey,
  ]);
  return entry;
}
