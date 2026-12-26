import {
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import type { WaypointClient } from "../core/client";
import { clientVisit } from "../core/client-visit";
import type { ScopeSignal } from "../core/scope";
import { deepActiveElement, deepTarget } from "./focus";
import { MODAL_DIALOG_SELECTOR } from "./dialog-selectors";
import { createNavigationRequests } from "./navigation-requests";
import type { TranscriptPosition } from "./transcript";
import type { FormatMessage, MessageKey } from "./i18n";

type NavigationModule = typeof import("./message-navigation");
type NavigationController = ReturnType<
  NavigationModule["createMessageNavigation"]
>;
let navigationCode: Promise<NavigationModule> | undefined;
let navigationModule: NavigationModule | undefined;
const loadNavigation = () =>
  (navigationCode ??= import("./message-navigation").then(
    (module) => (navigationModule = module),
    (error: unknown) => {
      // The next navigation asks for the code again.
      navigationCode = undefined;
      throw error;
    },
  ));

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
export interface Owner {
  client: WaypointClient;
  conversationId: string;
  visit?: ScopeSignal;
}
export interface NavigationInput {
  client: WaypointClient;
  ref?: Ref<WaypointChatHandle>;
  root: RefObject<HTMLElement | null>;
  transcript: RefObject<HTMLElement | null>;
  position: TranscriptPosition;
  keepEmptyPaused: RefObject<boolean>;
  format: FormatMessage;
  recordFocus(element: Element): void;
  reveal(id: string, callback: () => void): void;
}
export interface NavigationEffects {
  valid(): boolean;
  run(callback: () => void): void;
}
/** A pointer press on Back to latest. It lives from its mousedown until
 * the first of: its activation (the click that follows its primary
 * mouseup); a non-activating release or cancel; a mousedown, keydown or
 * focus change that is not part of it; window blur; supersede, interrupt,
 * admit, dispose, unmount or a conversation switch. A primary mouseup whose
 * click never arrives ends it without activation, retired on a task queued
 * from the mouseup.
 * `region` is the pressed [data-back-to-latest] element and `button` the
 * control the press began on; a press off any button (padding, the status
 * text) records no button and exempts nothing. */
export interface NavigationPress {
  region: Element;
  button: Element | null;
}
export interface NavigationCall {
  owner: Owner;
  source: Element | null;
  reader: number;
  at: number;
}
type NavigationRequests = ReturnType<typeof createNavigationRequests>;
export interface NavigationContext extends NavigationEnvironment {
  requests: NavigationRequests;
}
export interface NavigationEnvironment {
  latest: RefObject<NavigationInput>;
  mounted: RefObject<boolean>;
  composing: RefObject<Set<Element>>;
  generation: RefObject<number>;
  readerEpoch: RefObject<number>;
  /** The live press on Back to latest, from its mousedown until its
   * activation or another end (see NavigationPress): only the one focus
   * change it makes onto its button is not the reader's move. */
  pressing: RefObject<NavigationPress | undefined>;
  current(): Owner;
  effects(trackReader?: boolean): NavigationEffects;
  supersede(): void;
  publish(key: MessageKey): void;
  clearStatus(): void;
  changed(): void;
}
export function visible(element: Element): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = node.ownerDocument.defaultView?.getComputedStyle(node);
    if (
      node.matches('[hidden], [inert], [aria-hidden="true"]') ||
      style?.opacity === "0" ||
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
export function blocked(root: HTMLElement | null): boolean {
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
/** The one focus a live press owns: onto the button it pressed (or, for a
 * focusout, that button as where the focus goes). A press off any button
 * owns no focus. */
export function pressedFocus(
  press: NavigationPress | undefined,
  target: EventTarget | null,
): target is Element {
  return !!press && press.button !== null && target === press.button;
}
export function useMessageNavigation(value: NavigationInput) {
  const latest = useRef(value);
  latest.current = value;
  const mounted = useRef(false);
  const composing = useRef(new Set<Element>());
  const pressing = useRef<NavigationPress | undefined>(undefined);
  const requestsRef = useRef<NavigationRequests | undefined>(undefined);
  const generation = useRef(0);
  const readerEpoch = useRef(0);
  const activations = useRef(new WeakSet<Event>());
  const controller = useRef<NavigationController | undefined>(undefined);
  const [, changed] = useState(0);
  const [status, setStatus] = useState({ id: 0, text: "" });
  const clearStatus = () => {
    if (mounted.current)
      setStatus((status) => (status.text ? { ...status, text: "" } : status));
  };
  const publish = (key: MessageKey) => {
    effects().run(() => {
      const text = latest.current.format(key);
      setStatus((status) => ({ id: status.id + 1, text }));
    });
  };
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
    ) {
      identity.current = { client, conversationId, visit };
      generation.current++;
      pressing.current = undefined;
      latest.current.keepEmptyPaused.current = false;
    }
    return identity.current;
  };
  const owner = current();
  // Built-in navigation and removal handoffs need tickets before host code loads.
  const effects = (trackReader = true): NavigationEffects => {
    const owner = current();
    const at = generation.current;
    const reader = readerEpoch.current;
    const valid = () =>
      owner === current() &&
      at === generation.current &&
      (!trackReader || reader === readerEpoch.current) &&
      mounted.current &&
      !owner.client.signal?.aborted &&
      !owner.visit?.aborted &&
      !blocked(latest.current.root.current);
    return {
      valid,
      run(callback) {
        if (valid()) callback();
      },
    };
  };
  const supersede = () => {
    pressing.current = undefined;
    requestsRef.current?.supersede();
    generation.current++;
    const root = latest.current.root.current;
    const active = root && deepActiveElement(root.ownerDocument);
    if (active?.isConnected) latest.current.recordFocus(active);
    clearStatus();
    latest.current.keepEmptyPaused.current = false;
  };
  const interrupt = () => {
    pressing.current = undefined;
    requestsRef.current?.interrupt();
    readerEpoch.current++;
  };
  const environment: NavigationEnvironment = {
    latest,
    mounted,
    composing,
    generation,
    readerEpoch,
    pressing,
    current,
    effects,
    supersede,
    publish,
    clearStatus,
    changed: () => changed((count) => count + 1),
  };
  const requests = (requestsRef.current ??=
    createNavigationRequests(environment));
  const context: NavigationContext = { ...environment, requests };
  useLayoutEffect(() => {
    mounted.current = true;
    const root = value.root.current!;
    const document = root.ownerDocument;
    const editing = (target: EventTarget | null) => requests.editing(target);
    const start = (event: Event) => {
      if (event.target instanceof Element) {
        composing.current.add(event.target);
        if (editing(event.target)) interrupt();
      }
    };
    const end = (event: Event) => {
      if (event.target instanceof Element)
        composing.current.delete(event.target);
    };
    // A pointer press on Back to latest: the mousedown precedes the focus
    // it gives the button and the mouseup follows it, on touch as on
    // mouse. The press itself decides nothing — its activation does, or
    // its end without one. The region sits in this chat's root, beside
    // its transcript, so another chat's button still interrupts.
    const pressStart = (event: Event) => {
      // Any mousedown ends a press still recorded; this one replaces it
      // only if it lands on a button of this chat's region. A press on the
      // region's padding or status text records no button and exempts
      // nothing.
      pressing.current = undefined;
      const target = deepTarget(event);
      if (!(target instanceof Element)) return;
      const region = target.closest("[data-back-to-latest]");
      if (!region || !root.contains(region)) return;
      const button = target.closest("button");
      if (button) pressing.current = { region, button };
    };
    let retireTimer: ReturnType<typeof setTimeout> | undefined;
    const pressEnd = (event: Event) => {
      const press = pressing.current;
      if (!press) return;
      const target = deepTarget(event);
      // A primary mouseup on the button the press began on expects its
      // activation, the click that follows it. Any other end — another
      // button, another element, a cancel — leaves the press unresolved:
      // the focus it left on the button is the reader's interruption.
      const activating =
        event.type === "mouseup" &&
        (event as MouseEvent).button === 0 &&
        press.button !== null &&
        target instanceof Element &&
        target.closest("button") === press.button;
      if (activating) {
        // A microtask checkpoint runs after this mouseup listener, before
        // the click a real release generates, so the retirement must be a
        // task to land after that click. A real click clears the record
        // first and the activation supersedes; a click-less release leaves
        // it live, and the task interrupts then if the button kept the
        // focus, before the deadline guard can speak timeout.
        clearTimeout(retireTimer);
        retireTimer = setTimeout(() => {
          if (pressing.current !== press) return;
          pressing.current = undefined;
          const active = deepActiveElement(press.region.ownerDocument);
          if (pressedFocus(press, active)) interrupt();
        }, 0);
        return;
      }
      pressing.current = undefined;
      const active = deepActiveElement(press.region.ownerDocument);
      if (pressedFocus(press, active)) interrupt();
    };
    // The activation that ends an armed press; also the tidy end for a
    // press left armed by a release outside the window.
    const pressClick = () => {
      clearTimeout(retireTimer);
      pressing.current = undefined;
    };
    const focus = (event: Event) => {
      if (requests.ownsFocus(event)) return;
      // A live press owns the one focus change it makes: onto its button,
      // or out of the element that had it with that button as where the
      // focus goes. A focus change that goes anywhere else ends the press
      // and is the reader's interruption.
      if (
        (event.type === "focusin" &&
          pressedFocus(pressing.current, deepTarget(event))) ||
        (event.type === "focusout" &&
          pressedFocus(pressing.current, (event as FocusEvent).relatedTarget))
      )
        return;
      interrupt();
    };
    const edit = (event: Event) => {
      if (editing(deepTarget(event))) interrupt();
    };
    const reader = (event: Event) => {
      const target = deepTarget(event);
      if (!(target instanceof Element)) return;
      if (target.closest("[data-outline-link], [data-back-to-latest]")) return;
      if (latest.current.transcript.current?.contains(target)) interrupt();
    };
    const key = (event: KeyboardEvent) => {
      // A keydown is never part of a pointer press: it ends any recorded one.
      pressing.current = undefined;
      if (event.defaultPrevented || activations.current.has(event)) return;
      if (
        [
          "ArrowUp",
          "ArrowDown",
          "PageUp",
          "PageDown",
          "Home",
          "End",
          " ",
        ].includes(event.key)
      )
        reader(event);
    };
    const windowBlur = () => {
      pressing.current = undefined;
      interrupt();
    };
    document.addEventListener("compositionstart", start, true);
    document.addEventListener("compositionend", end, true);
    document.addEventListener("mousedown", pressStart, true);
    document.addEventListener("mouseup", pressEnd, true);
    document.addEventListener("pointercancel", pressEnd, true);
    document.addEventListener("click", pressClick, true);
    document.addEventListener("focusin", focus, true);
    document.addEventListener("focusout", focus, true);
    document.addEventListener("beforeinput", edit, true);
    document.addEventListener("input", edit, true);
    document.addEventListener("keydown", key);
    for (const type of ["wheel", "pointerdown", "touchstart", "touchmove"])
      document.addEventListener(type, reader, true);
    document.defaultView?.addEventListener("blur", windowBlur);
    const mutations = new MutationObserver(() => {
      requests.observe();
    });
    mutations.observe(document.documentElement, {
      attributes: true,
      childList: true,
      subtree: true,
      attributeFilter: [
        "hidden",
        "inert",
        "style",
        "class",
        "open",
        "aria-modal",
      ],
    });
    return () => {
      mounted.current = false;
      pressing.current = undefined;
      clearTimeout(retireTimer);
      clearStatus();
      requests.observe();
      generation.current++;
      mutations.disconnect();
      document.removeEventListener("compositionstart", start, true);
      document.removeEventListener("compositionend", end, true);
      document.removeEventListener("mousedown", pressStart, true);
      document.removeEventListener("mouseup", pressEnd, true);
      document.removeEventListener("pointercancel", pressEnd, true);
      document.removeEventListener("click", pressClick, true);
      document.removeEventListener("focusin", focus, true);
      document.removeEventListener("focusout", focus, true);
      document.removeEventListener("beforeinput", edit, true);
      document.removeEventListener("input", edit, true);
      document.removeEventListener("keydown", key);
      for (const type of ["wheel", "pointerdown", "touchstart", "touchmove"])
        document.removeEventListener(type, reader, true);
      document.defaultView?.removeEventListener("blur", windowBlur);
    };
  }, [value.root]);
  useLayoutEffect(() => {
    clearStatus();
    const observe = () => {
      if (
        owner !== current() ||
        value.client.signal?.aborted ||
        owner.visit?.aborted
      )
        clearStatus();
      requests.observe();
    };
    const unsubscribe = value.client.subscribe(observe);
    const signal = value.client.signal;
    const visit = clientVisit(value.client);
    signal?.addEventListener("abort", observe);
    visit?.addEventListener("abort", observe);
    observe();
    return () => {
      unsubscribe();
      signal?.removeEventListener("abort", observe);
      visit?.removeEventListener("abort", observe);
    };
  }, [value.client, owner]);
  useLayoutEffect(() => {
    controller.current?.flush();
  });
  const handle = useMemo<WaypointChatHandle>(
    () => ({
      navigateToMessage(destination, options) {
        const root = latest.current.root.current;
        const source = root && deepActiveElement(root.ownerDocument);
        const call: NavigationCall = {
          owner,
          source,
          reader: readerEpoch.current,
          at: performance.now(),
        };
        const { request, result } = requests.admit(call, destination, options);
        if (!request) return result;
        const run = (module: NavigationModule) => {
          if (!requests.observe(request)) return;
          (controller.current ??=
            module.createMessageNavigation(context)).start(request);
        };
        if (navigationModule) run(navigationModule);
        else
          void loadNavigation().then(run, () => {
            if (requests.observe(request))
              requests.finish(request, { ok: false, code: "unavailable" });
          });
        return result;
      },
    }),
    [owner],
  );
  useImperativeHandle(value.ref, () => handle, [handle]);
  return {
    handle,
    status,
    effects,
    supersede,
    interrupt,
    pending: requests.pending,
    completed: requests.completed,
    activation: (event: Event) => activations.current.add(event),
  };
}
