import { createContext, useContext, useLayoutEffect, useRef } from "react";
import type { FormSession } from "../core/form-fill";

interface PopupGeneration {
  session: FormSession;
  open: boolean;
  field?: string;
}
export const createPopupGenerations = () =>
  new Map<FormSession, PopupGeneration>();
export const PopupGenerations = createContext<ReturnType<
  typeof createPopupGenerations
> | null>(null);

export function usePopupGeneration(
  session: FormSession,
  open: boolean,
  field?: string,
): void {
  const generations = useContext(PopupGenerations)!;
  const mounted = useRef<PopupGeneration | undefined>(undefined);
  useLayoutEffect(() => {
    const previous = generations.get(session);
    if (previous && (previous.open !== open || previous.field !== field))
      session.cancel();
    const entry = { session, open, field };
    generations.set(session, entry);
    mounted.current = entry;
    return () => {
      // React attaches replacement controls before this checkpoint; a
      // permanent removal has no replacement to take over the generation.
      queueMicrotask(() => {
        if (generations.get(session) !== entry) return;
        generations.delete(session);
        if (mounted.current === entry || mounted.current?.session !== session)
          session.cancel();
      });
    };
  }, [generations, session, open, field]);
}
