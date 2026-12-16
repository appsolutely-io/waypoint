import {
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  type Ref,
  type RefObject,
} from "react";
import type { WaypointClient } from "../core/client";
import { clientVisit } from "../core/client-visit";
import type { ScopeSignal } from "../core/scope";
import { deepActiveElement } from "./focus";
import { MODAL_DIALOG_SELECTOR } from "./dialog-selectors";
import type { TranscriptPosition } from "./transcript";

export interface MessageDestination {
  readonly version: 1;
  readonly conversationId: string;
  readonly messageId: string;
}
export interface MessageNavigationOptions {
  readonly focus?: "message" | "preserve";
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}
export type MessageNavigationCode =
  | "invalid-destination"
  | "wrong-conversation"
  | "unavailable"
  | "cancelled"
  | "superseded"
  | "interrupted"
  | "timeout"
  | "detached"
  | "disposed"
  | "client-changed";
export type MessageNavigationResult =
  | { readonly ok: true; readonly focus: "message" | "preserved" }
  | { readonly ok: false; readonly code: MessageNavigationCode };
export interface WaypointChatHandle {
  navigateToMessage(
    destination: MessageDestination,
    options?: MessageNavigationOptions,
  ): Promise<MessageNavigationResult>;
}
interface Owner {
  client: WaypointClient;
  conversationId: string;
  visit?: ScopeSignal;
}
interface Input {
  destination: MessageDestination;
  options: MessageNavigationOptions;
}
const DEFAULT_TIMEOUT = 30_000;
const MAX_TIMEOUT = 2_147_483_647;
const scalarId = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  ![...value].some((character) => {
    const point = character.codePointAt(0)!;
    return point >= 0xd800 && point <= 0xdfff;
  });
function input(destination: unknown, options: unknown): Input | undefined {
  try {
    if (
      !destination ||
      typeof destination !== "object" ||
      Array.isArray(destination)
    )
      return;
    const value = destination as Record<string, unknown>;
    if (
      value.version !== 1 ||
      !scalarId(value.conversationId) ||
      !scalarId(value.messageId)
    )
      return;
    if (
      options !== undefined &&
      (!options || typeof options !== "object" || Array.isArray(options))
    )
      return;
    const config = (options ?? {}) as MessageNavigationOptions;
    if (
      config.focus !== undefined &&
      config.focus !== "preserve" &&
      config.focus !== "message"
    )
      return;
    const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT;
    if (
      config.timeoutMs === null ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs <= 0 ||
      timeoutMs > MAX_TIMEOUT
    )
      return;
    const signal = config.signal;
    if (signal !== undefined) {
      const aborted = Object.getOwnPropertyDescriptor(
        AbortSignal.prototype,
        "aborted",
      )?.get;
      if (!aborted || typeof aborted.call(signal) !== "boolean") return;
    }
    return {
      destination: {
        version: 1,
        conversationId: value.conversationId,
        messageId: value.messageId,
      },
      options: { focus: config.focus ?? "preserve", timeoutMs, signal },
    };
  } catch {
    return;
  }
}
function visible(element: Element): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = node.ownerDocument.defaultView?.getComputedStyle(node);
    if (
      node.matches("[hidden], [inert]") ||
      style?.display === "none" ||
      style?.visibility === "hidden" ||
      style?.visibility === "collapse"
    )
      return false;
  }
  return (
    typeof element.checkVisibility !== "function" ||
    element.checkVisibility({ visibilityProperty: true })
  );
}
function blocked(root: HTMLElement | null): boolean {
  return (
    !root ||
    !visible(root) ||
    [
      ...root.ownerDocument.querySelectorAll(
        `${MODAL_DIALOG_SELECTOR}, dialog[open]`,
      ),
    ].some((modal) => visible(modal) && !modal.contains(root))
  );
}
interface Guards {
  owner: Owner;
  current: Owner;
  mounted: boolean;
  root: HTMLElement | null;
  destination: MessageDestination;
  options: MessageNavigationOptions;
  pending?: boolean;
  deadline?: boolean;
  superseded?: boolean;
  readerLost?: boolean;
}
// Admission and every pending observation share this precedence.
function guard(value: Guards): MessageNavigationCode | undefined {
  const { owner, current, options } = value;
  if (!value.mounted) return "detached";
  if (owner.client !== current.client) return "client-changed";
  if (owner.client.signal?.aborted) return "disposed";
  if (
    owner !== current ||
    owner.visit?.aborted ||
    value.destination.conversationId !== current.conversationId
  )
    return "wrong-conversation";
  if (!owner.client.signal) return "unavailable";
  if (options.signal?.aborted) return "cancelled";
  if (value.deadline) return "timeout";
  if (value.superseded) return "superseded";
  if (blocked(value.root)) return value.pending ? "interrupted" : "unavailable";
  if (value.readerLost) return "interrupted";
}
interface NavigationInput {
  client: WaypointClient;
  ref?: Ref<WaypointChatHandle>;
  root: RefObject<HTMLElement | null>;
  transcript: RefObject<HTMLElement | null>;
  position: TranscriptPosition;
}
export function useMessageNavigation(value: NavigationInput) {
  const latest = useRef(value);
  latest.current = value;
  const mounted = useRef(false);
  const composing = useRef(new Set<Element>());
  const identity = useRef<Owner>({
    client: value.client,
    conversationId: value.client.getSnapshot().conversationId,
    visit: clientVisit(value.client),
  });
  const current = (): Owner => {
    const client = latest.current.client;
    const conversationId = client.getSnapshot().conversationId;
    const visit = clientVisit(client);
    if (
      identity.current.client !== client ||
      identity.current.conversationId !== conversationId ||
      identity.current.visit !== visit
    )
      identity.current = { client, conversationId, visit };
    return identity.current;
  };
  const owner = current();
  useLayoutEffect(() => {
    mounted.current = true;
    const document = value.root.current!.ownerDocument;
    const start = (event: Event) => {
      if (event.target instanceof Element) composing.current.add(event.target);
    };
    const end = (event: Event) => {
      if (event.target instanceof Element)
        composing.current.delete(event.target);
    };
    document.addEventListener("compositionstart", start, true);
    document.addEventListener("compositionend", end, true);
    return () => {
      mounted.current = false;
      document.removeEventListener("compositionstart", start, true);
      document.removeEventListener("compositionend", end, true);
    };
  }, [value.root]);
  useLayoutEffect(
    () =>
      value.client.subscribe(() => {
        current();
      }),
    [value.client],
  );
  const handle = useMemo<WaypointChatHandle>(
    () => ({
      navigateToMessage(destination, options) {
        const parsed = input(destination, options);
        if (!parsed)
          return Promise.resolve({ ok: false, code: "invalid-destination" });
        const root = latest.current.root.current;
        const active = root && deepActiveElement(root.ownerDocument);
        const code = guard({
          ...parsed,
          owner,
          current: current(),
          root,
          mounted: mounted.current,
          readerLost:
            (!!active && composing.current.has(active)) ||
            latest.current.position.gestureActive(),
        });
        return Promise.resolve({ ok: false, code: code ?? "unavailable" });
      },
    }),
    [owner],
  );
  useImperativeHandle(value.ref, () => handle, [handle]);
  return { handle };
}
