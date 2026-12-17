import type {
  MessageDestination,
  MessageNavigationOptions,
  MessageNavigationCode,
  MessageNavigationResult,
  NavigationInput,
  NavigationEnvironment,
  NavigationCall,
  Owner,
} from "./navigation";
import { blocked } from "./navigation";
import { deepActiveElement, deepTarget } from "./focus";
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
// One layout epoch for every chat in the document. What decides a
// remembered answer — the elements and the geometry they take in the
// current layout — changes only through a DOM change, a resize, a scroll
// or a late font load, so observers of those advance this counter.
let layoutEpoch = 0;
/** Records that something which can change the layout changed. */
export function layoutChanged(): void {
  layoutEpoch++;
}
const eligibility = new WeakMap<
  HTMLElement,
  {
    source: Element | null;
    target: HTMLElement;
    epoch: number;
    answer: boolean;
  }
>();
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
  if (!target) return false;
  const remembered = eligibility.get(box);
  if (
    remembered &&
    remembered.source === source &&
    remembered.target === target &&
    remembered.epoch === layoutEpoch
  )
    return remembered.answer;
  const answer = messagePosition(box, target, source) !== undefined;
  eligibility.set(box, { source, target, epoch: layoutEpoch, answer });
  return answer;
}
export interface NavigationRequest extends Input {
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
export function createNavigationRequests(context: NavigationEnvironment) {
  const {
    latest,
    mounted,
    composing,
    generation,
    readerEpoch,
    current,
    publish,
    clearStatus,
    supersede,
  } = context;
  const active: { current: NavigationRequest | undefined } = {
    current: undefined,
  };
  let completed: Owner | undefined;
  const check = (
    request: NavigationRequest,
  ): MessageNavigationCode | undefined => {
    const root = latest.current.root.current;
    const focus = root && deepActiveElement(root.ownerDocument);
    return guard({
      ...request,
      current: current(),
      root,
      mounted: mounted.current,
      pending: true,
      deadline: performance.now() >= request.deadline,
      superseded:
        request.superseded || request.generation !== generation.current,
      readerLost:
        request.readerLost ||
        (!!request.source && !request.source.isConnected) ||
        (!request.committing && focus !== request.source) ||
        !preservesFocus(latest.current, request, request.source),
    });
  };
  const finish = (
    request: NavigationRequest,
    result: MessageNavigationResult,
    silent = false,
  ) => {
    if (request.settled) return;
    request.settled = true;
    request.cleanup();
    if (active.current === request) active.current = undefined;
    latest.current.keepEmptyPaused.current = result.ok;
    completed = result.ok ? request.owner : undefined;
    if (result.ok && result.focus === "preserved")
      publish("chat.navigation.shown");
    else if (
      !silent &&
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
  return {
    active,
    observe,
    finish,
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
    editing: (target: EventTarget | null): boolean =>
      !!active.current && active.current.source === target,
    pending: (): boolean => active.current !== undefined,
    completed: (): boolean =>
      completed !== undefined && completed === current(),
    admit(
      call: NavigationCall,
      destination: MessageDestination,
      options?: MessageNavigationOptions,
    ): {
      result: Promise<MessageNavigationResult>;
      request?: NavigationRequest;
    } {
      const parsed = input(destination, options);
      if (!parsed)
        return {
          result: Promise.resolve({ ok: false, code: "invalid-destination" }),
        };
      const root = latest.current.root.current;
      const source = call.source;
      const code = guard({
        ...parsed,
        owner: call.owner,
        current: current(),
        root,
        mounted: mounted.current,
        readerLost:
          call.reader !== readerEpoch.current ||
          (!!source && !source.isConnected) ||
          (root && deepActiveElement(root.ownerDocument)) !== source ||
          (!!source && composing.current.has(source)) ||
          latest.current.position.gestureActive() ||
          !preservesFocus(latest.current, parsed, source),
      });
      if (code) return { result: Promise.resolve({ ok: false, code }) };
      supersede();
      completed = undefined;
      const request: NavigationRequest = {
        ...parsed,
        owner: call.owner,
        source,
        generation: generation.current,
        phase: call.owner.client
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
      let timer: ReturnType<typeof setTimeout>;
      const onAbort = () => {
        if (observe(request))
          timer = setTimeout(
            onAbort,
            Math.max(0, request.deadline - performance.now()),
          );
      };
      timer = setTimeout(
        onAbort,
        Math.max(0, request.deadline - performance.now()),
      );
      request.options.signal?.addEventListener("abort", onAbort, {
        once: true,
      });
      request.cleanup = () => {
        clearTimeout(timer);
        request.options.signal?.removeEventListener("abort", onAbort);
      };
      latest.current.keepEmptyPaused.current = true;
      latest.current.position.pause();
      return { result, request };
    },
  };
}
