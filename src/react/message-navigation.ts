import type {
  MessageDestination,
  MessageNavigationOptions,
  MessageNavigationCode,
  MessageNavigationResult,
  NavigationInput,
  NavigationContext,
  NavigationCall,
  Owner,
} from "./navigation";
import { blocked, visible } from "./navigation";
import { deepActiveElement, deepTarget, moveFocus } from "./focus";
import { messagePosition } from "./navigation-position";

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
function preservesFocus(
  value: NavigationInput,
  input: Input,
  source: Element | null,
): boolean {
  const box = value.transcript.current;
  const article = source?.closest("article[data-message-id]");
  if (
    input.options.focus !== "preserve" ||
    !box ||
    !article ||
    !box.contains(article) ||
    article.getAttribute("data-message-id") === input.destination.messageId
  )
    return true;
  const target = [
    ...box.querySelectorAll<HTMLElement>("article[data-message-id]"),
  ].find(
    (row) =>
      row.getAttribute("data-message-id") === input.destination.messageId,
  );
  return !!target && messagePosition(box, target, source) !== undefined;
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
export function createMessageNavigation(context: NavigationContext) {
  const {
    latest,
    mounted,
    composing,
    generation,
    readerEpoch,
    current,
    publish,
    clearStatus,
    changed,
    supersede,
  } = context;
  const active: { current: Request | undefined } = { current: undefined };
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
        (!request.committing && focus !== request.source) ||
        !preservesFocus(latest.current, request, request.source),
    });
  };
  const finish = (request: Request, result: MessageNavigationResult) => {
    if (request.settled) return;
    request.settled = true;
    request.cleanup();
    if (active.current === request) active.current = undefined;
    latest.current.keepEmptyPaused.current = result.ok;
    if (result.ok && result.focus === "preserved")
      publish("chat.navigation.shown");
    else if (
      !result.ok &&
      (result.code === "unavailable" || result.code === "timeout")
    )
      publish(
        result.code === "timeout"
          ? "chat.navigation.timeout"
          : "chat.navigation.unavailable",
      );
    else clearStatus();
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
    if (
      !article ||
      !member ||
      !visible(article) ||
      article.hasAttribute("data-body-unavailable")
    )
      return finish(request, { ok: false, code: "unavailable" });
    const retained = request.source && article.contains(request.source);
    const focused =
      retained ||
      (request.options.focus === "preserve" &&
        request.source &&
        box!.contains(request.source))
        ? request.source
        : article;
    const top = messagePosition(box!, article, focused);
    if (top === undefined)
      return finish(request, { ok: false, code: "unavailable" });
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
    const timer = setTimeout(
      onAbort,
      Math.max(0, request.deadline - performance.now()),
    );
    request.cleanup = () => {
      clearTimeout(timer);
      request.options.signal?.removeEventListener("abort", onAbort);
    };
    if (request.phase === "loading") {
      publish("chat.navigation.loading");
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
          changed();
        },
        () => {
          if (request.generation === generation.current && observe(request))
            finish(request, { ok: false, code: "unavailable" });
        },
      );
    }
    changed();
  };
  return {
    observe,
    flush() {
      const request = active.current;
      if (!observe(request) || !request || request.phase === "loading") return;
      if (
        !latest.current.client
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
      latest.current.reveal(request.destination.messageId, () =>
        commit(request),
      );
    },
    supersede() {
      const request = active.current;
      if (request) {
        request.superseded = true;
        observe(request);
      }
    },
    interrupt() {
      const request = active.current;
      if (request) {
        request.readerLost = true;
        observe(request);
      }
    },
    ownsFocus(event: Event): boolean {
      const expected = active.current?.committing;
      const target = deepTarget(event);
      const related = (event as FocusEvent).relatedTarget;
      return (
        !!expected &&
        ((event.type === "focusout" &&
          target === expected.source &&
          related === expected.target) ||
          (event.type === "focusin" &&
            target === expected.target &&
            (related === expected.source ||
              (expected.source === expected.target.ownerDocument.body &&
                related === null))))
      );
    },
    editing(target: EventTarget | null): boolean {
      return !!active.current && active.current.source === target;
    },
    pending: () => active.current !== undefined,
    navigate(
      call: NavigationCall,
      destination: MessageDestination,
      options?: MessageNavigationOptions,
    ): Promise<MessageNavigationResult> {
      const owner = call.owner;
      const parsed = input(destination, options);
      if (!parsed)
        return Promise.resolve({ ok: false, code: "invalid-destination" });
      const root = latest.current.root.current;
      const source = call.source;
      const code = guard({
        ...parsed,
        owner,
        current: current(),
        root,
        mounted: mounted.current,
        deadline: performance.now() >= call.at + parsed.options.timeoutMs!,
        superseded: call.generation !== generation.current,
        readerLost:
          call.reader !== readerEpoch.current ||
          (!!source && !source.isConnected) ||
          (root && deepActiveElement(root.ownerDocument)) !== source ||
          (!!source && composing.current.has(source)) ||
          latest.current.position.gestureActive() ||
          !preservesFocus(latest.current, parsed, source),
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
        deadline: call.at + parsed.options.timeoutMs!,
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
  };
}
