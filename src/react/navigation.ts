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
import { deepActiveElement, deepTarget, moveFocus } from "./focus";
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
  keepEmptyPaused: RefObject<boolean>;
  reveal(id: string, callback: () => void): void;
}
interface Request extends Input {
  owner: Owner;
  generation: number;
  source: Element | null;
  phase: "loading" | "revealing";
  queued: boolean;
  settled: boolean;
  readerLost: boolean;
  superseded: boolean;
  deadline: number;
  finish(result: MessageNavigationResult): void;
  cleanup(): void;
  committing?: { source: Element | null; target: HTMLElement };
}
export interface NavigationEffects {
  valid(): boolean;
  run(callback: () => void): void;
}
export function useMessageNavigation(value: NavigationInput) {
  const latest = useRef(value);
  latest.current = value;
  const mounted = useRef(false);
  const composing = useRef(new Set<Element>());
  const generation = useRef(0);
  const readerEpoch = useRef(0);
  const activations = useRef(new WeakSet<Event>());
  const active = useRef<Request | undefined>(undefined);
  const [, changed] = useState(0);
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
      latest.current.keepEmptyPaused.current = false;
    }
    return identity.current;
  };
  const owner = current();
  const check = (request: Request): MessageNavigationCode | undefined => {
    const root = latest.current.root.current;
    const focus = root && deepActiveElement(root.ownerDocument);
    return guard({
      ...request,
      owner: request.owner,
      current: current(),
      root,
      mounted: mounted.current,
      pending: true,
      deadline: performance.now() >= request.deadline,
      readerLost:
        request.readerLost ||
        (!!request.source && !request.source.isConnected) ||
        (!request.committing && focus !== request.source),
    });
  };
  const finish = (request: Request, result: MessageNavigationResult) => {
    if (request.settled) return;
    request.settled = true;
    request.cleanup();
    if (active.current === request) active.current = undefined;
    latest.current.keepEmptyPaused.current = result.ok;
    request.finish(result);
  };
  const observe = (request = active.current): boolean => {
    if (!request || request.settled || active.current !== request) return false;
    const code = check(request);
    if (code) {
      finish(request, { ok: false, code });
      return false;
    }
    return true;
  };
  // Queued effects keep the generation and owner at creation, including descendants.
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
    const request = active.current;
    if (request) {
      request.superseded = true;
      observe(request);
    }
    generation.current++;
    latest.current.keepEmptyPaused.current = false;
  };
  const interrupt = () => {
    const request = active.current;
    if (request) {
      request.readerLost = true;
      observe(request);
    }
    readerEpoch.current++;
  };
  const commit = (request: Request) => {
    if (request.generation !== generation.current || !observe(request)) return;
    const env = latest.current;
    const box = env.transcript.current;
    const article =
      box &&
      [...box.querySelectorAll<HTMLElement>("article[data-message-id]")].find(
        (element) =>
          element.getAttribute("data-message-id") ===
          request.destination.messageId,
      );
    const member = env.client
      .getSnapshot()
      .conversation?.messages.some(
        (message) => message.id === request.destination.messageId,
      );
    if (!article || !member || !visible(article))
      return finish(request, { ok: false, code: "unavailable" });
    const retained = request.source && article.contains(request.source);
    const top =
      retained && request.source !== article ? box!.scrollTop : undefined;
    if (!observe(request)) return;
    env.position.toMessage(request.destination.messageId, {
      paused: true,
      top,
    });
    if (!observe(request)) return;
    if (request.options.focus === "message" && !retained) {
      request.committing = { source: request.source, target: article };
      const moved = moveFocus(article, {
        root: env.root.current!,
        preventScroll: true,
        authorize: () => observe(request),
      });
      if (!observe(request)) return;
      request.committing = undefined;
      if (!moved || deepActiveElement(article.ownerDocument) !== article)
        return finish(request, { ok: false, code: "unavailable" });
    }
    finish(request, {
      ok: true,
      focus: request.options.focus === "message" ? "message" : "preserved",
    });
  };
  const begin = (request: Request) => {
    const env = latest.current;
    env.keepEmptyPaused.current = true;
    env.position.pause();
    const onAbort = () => {
      observe(request);
    };
    request.options.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(onAbort, request.options.timeoutMs);
    request.cleanup = () => {
      clearTimeout(timer);
      request.options.signal?.removeEventListener("abort", onAbort);
    };
    if (request.phase === "loading") {
      let load: Promise<boolean>;
      try {
        load = env.client.loadMessage(request.destination.messageId);
      } catch {
        finish(request, { ok: false, code: "unavailable" });
        return;
      }
      void Promise.resolve(load).then(
        (loaded) => {
          if (request.generation !== generation.current || !observe(request))
            return;
          if (!loaded) {
            finish(request, { ok: false, code: "unavailable" });
            return;
          }
          request.phase = "revealing";
          changed((count) => count + 1);
        },
        () => {
          if (request.generation === generation.current && observe(request))
            finish(request, { ok: false, code: "unavailable" });
        },
      );
    }
    changed((count) => count + 1);
  };
  useLayoutEffect(() => {
    mounted.current = true;
    const document = value.root.current!.ownerDocument;
    const start = (event: Event) => {
      if (event.target instanceof Element) {
        composing.current.add(event.target);
        if (active.current?.source === event.target) interrupt();
      }
    };
    const end = (event: Event) => {
      if (event.target instanceof Element)
        composing.current.delete(event.target);
    };
    const focus = (event: Event) => {
      const request = active.current;
      const expected = request?.committing;
      const target = deepTarget(event);
      const related = (event as FocusEvent).relatedTarget;
      if (
        expected &&
        ((event.type === "focusout" &&
          target === expected.source &&
          related === expected.target) ||
          (event.type === "focusin" &&
            target === expected.target &&
            related === expected.source))
      )
        return;
      interrupt();
    };
    const edit = (event: Event) => {
      if (active.current?.source === deepTarget(event)) interrupt();
    };
    const reader = (event: Event) => {
      const target = deepTarget(event);
      if (!(target instanceof Element)) return;
      if (target.closest("[data-outline-link], [data-back-to-latest]")) return;
      if (latest.current.transcript.current?.contains(target)) interrupt();
    };
    const key = (event: KeyboardEvent) => {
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
    const windowBlur = () => interrupt();
    document.addEventListener("compositionstart", start, true);
    document.addEventListener("compositionend", end, true);
    document.addEventListener("focusin", focus, true);
    document.addEventListener("focusout", focus, true);
    document.addEventListener("beforeinput", edit, true);
    document.addEventListener("input", edit, true);
    document.addEventListener("keydown", key);
    for (const type of ["wheel", "pointerdown", "touchstart", "touchmove"])
      document.addEventListener(type, reader, true);
    document.defaultView?.addEventListener("blur", windowBlur);
    const mutations = new MutationObserver(() => {
      observe();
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
      observe();
      generation.current++;
      mutations.disconnect();
      document.removeEventListener("compositionstart", start, true);
      document.removeEventListener("compositionend", end, true);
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
    const observeCurrent = () => {
      current();
      observe();
    };
    const unsubscribe = value.client.subscribe(observeCurrent);
    const signal = value.client.signal;
    const visit = clientVisit(value.client);
    signal?.addEventListener("abort", observeCurrent);
    visit?.addEventListener("abort", observeCurrent);
    observeCurrent();
    return () => {
      unsubscribe();
      signal?.removeEventListener("abort", observeCurrent);
      visit?.removeEventListener("abort", observeCurrent);
    };
  }, [value.client, owner]);
  useLayoutEffect(() => {
    const request = active.current;
    if (!observe(request) || !request || request.phase === "loading") return;
    if (
      !value.client
        .getSnapshot()
        .conversation?.messages.some(
          (message) => message.id === request.destination.messageId,
        )
    ) {
      finish(request, { ok: false, code: "unavailable" });
      return;
    }
    if (request.queued) return;
    request.queued = true;
    value.reveal(request.destination.messageId, () => commit(request));
  });
  const handle = useMemo<WaypointChatHandle>(
    () => ({
      navigateToMessage(destination, options) {
        const parsed = input(destination, options);
        if (!parsed)
          return Promise.resolve({ ok: false, code: "invalid-destination" });
        const root = latest.current.root.current;
        const source = root && deepActiveElement(root.ownerDocument);
        const code = guard({
          ...parsed,
          owner,
          current: current(),
          root,
          mounted: mounted.current,
          readerLost:
            (!!source && composing.current.has(source)) ||
            latest.current.position.gestureActive(),
        });
        if (code) return Promise.resolve({ ok: false, code });
        supersede();
        const request: Request = {
          ...parsed,
          owner,
          source,
          generation: generation.current,
          phase: owner.client
            .getSnapshot()
            .conversation?.messages.some(
              (message) => message.id === parsed.destination.messageId,
            )
            ? "revealing"
            : "loading",
          queued: false,
          settled: false,
          readerLost: false,
          superseded: false,
          deadline: performance.now() + parsed.options.timeoutMs!,
          finish: () => {},
          cleanup: () => {},
        };
        const result = new Promise<MessageNavigationResult>((resolve) => {
          request.finish = resolve;
        });
        active.current = request;
        begin(request);
        return result;
      },
    }),
    [owner],
  );
  useImperativeHandle(value.ref, () => handle, [handle]);
  return {
    handle,
    effects,
    supersede,
    interrupt,
    pending: () => active.current !== undefined,
    activation: (event: Event) => activations.current.add(event),
  };
}
