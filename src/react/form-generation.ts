import { createContext, useContext, useLayoutEffect, useMemo } from "react";
import type { FormSession } from "../core/form-fill";
import type { PopupWork } from "./form-extras";
import { useOwnedState } from "./headless";

export interface PopupGeneration {
  session: FormSession;
  open: boolean;
  field?: string;
  current: boolean;
  attachment?: object;
  work?: PopupWork;
}
export const createPopupGenerations = () => new Set<PopupGeneration>();
export const PopupGenerations = createContext<Set<PopupGeneration> | null>(
  null,
);

export function usePopupGeneration(
  session: FormSession,
  open: boolean,
  field?: string,
): PopupGeneration {
  const generations = useContext(PopupGenerations)!;
  const owner = useMemo(() => ({}), [generations, session, open, field]);
  const [entry, setEntry] = useOwnedState<PopupGeneration>(owner, () => ({
    session,
    open,
    field,
    current: true,
  }));
  useLayoutEffect(() => {
    // Only a detached popup can hand work to replacement controls; a
    // simultaneously mounted popup on this session owns different work.
    const previous = [...generations].find(
      (item) =>
        !item.attachment &&
        item.current &&
        item.session === session &&
        item.open === open &&
        item.field === field &&
        session.getSnapshot().pending,
    );
    const attached = previous ?? entry;
    if (attached !== entry) setEntry(attached);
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
  }, [generations, session, open, field, entry, setEntry]);
  return entry;
}
