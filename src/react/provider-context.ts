import { createContext, useContext } from "react";
import type { ClientSnapshot } from "../core/client";
import type { ContextValue } from "./ui";
import { englishCloseLabel } from "./drawer-label";

export const Context = createContext<ContextValue | null>(null);

export function useDrawerCloseLabel(closeLabel?: string): string {
  const format = useContext(Context)?.format;
  return closeLabel || (format ? format("chat.close") : englishCloseLabel);
}

/** The scheme the chat draws in, for controls rendered outside its root. */
export function useColorScheme(): "light" | "dark" {
  return useContext(Context)?.colorScheme ?? "light";
}

/** A send, or a request the reply gate holds, is in flight: Send waits. */
export const replyInFlight = (
  snapshot: Pick<ClientSnapshot, "sending" | "replying">,
) => snapshot.sending || !!snapshot.replying;

export function useProvider() {
  const value = useContext(Context);
  if (!value) throw new Error("WaypointProvider is required");
  return value;
}

export function context() {
  return useProvider();
}
