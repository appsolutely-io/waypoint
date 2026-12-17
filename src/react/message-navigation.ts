import type { NavigationContext, NavigationInput } from "./navigation";
import type { NavigationRequest } from "./navigation-requests";
import { visible } from "./navigation";
import { deepActiveElement, moveFocus } from "./focus";
import {
  messageHeldOffset,
  messagePosition,
  messageVisible,
} from "./navigation-position";

export function createMessageNavigation(context: NavigationContext) {
  const { latest, generation, changed, publish } = context;
  const { active, observe, finish } = context.requests;
  const target = (request: NavigationRequest) => {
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
    return { env, box: box!, article, retained, focused };
  };
  // No permitted position remains after the focus commitment reshaped the
  // layout: the request fails, and focus returns to the element that had it
  // before the navigation moved it, when the article still holds focus and
  // that element is still in the document to take it back.
  const focusKeptArticle = (
    request: NavigationRequest,
    env: NavigationInput,
    article: HTMLElement,
  ) => {
    const prior = request.source;
    finish(request, { ok: false, code: "unavailable" });
    if (
      prior instanceof HTMLElement &&
      prior.isConnected &&
      deepActiveElement(article.ownerDocument) === article
    )
      moveFocus(prior, {
        root: env.root.current!,
        preventScroll: true,
        authorize: () => true,
      });
  };
  const settle = (
    request: NavigationRequest,
    env: NavigationInput,
    article: HTMLElement,
    retained: boolean | null,
  ) => {
    if (!observe(request)) return;
    request.committing = undefined;
    if (retained) env.recordFocus(request.source!);
    finish(request, {
      ok: true,
      focus: request.options.focus === "message" ? "message" : "preserved",
    });
  };
  const commit = (request: NavigationRequest) => {
    const current = target(request);
    if (!current) return;
    const { env, box, article, retained, focused } = current;
    if (!messageVisible(box, article, focused))
      return finish(request, { ok: false, code: "unavailable" });
    if (!observe(request)) return;
    if (request.options.focus === "message" && !retained) {
      request.committing = { source: request.source, target: article };
      const moved = moveFocus(article, {
        root: env.root.current!,
        preventScroll: true,
        authorize: () => observe(request),
      });
      if (!observe(request)) return;
      if (!moved || deepActiveElement(article.ownerDocument) !== article)
        return finish(request, { ok: false, code: "unavailable" });
      if (!messageVisible(box, article, focused)) {
        // The focus itself can change the layout; the nearest position
        // that keeps the article and the focus target at least one pixel
        // inside the permitted area — the transcript's visible box reduced
        // by its computed scroll-padding — is chosen once more before this
        // may fail.
        const again = messagePosition(box, article, focused);
        if (again === undefined || !observe(request))
          return focusKeptArticle(request, env, article);
        env.position.toMessage(request.destination.messageId, {
          paused: true,
          top: again,
          hold: messageHeldOffset(box, article, focused),
        });
        if (!observe(request) || !messageVisible(box, article, focused))
          return focusKeptArticle(request, env, article);
        return settle(request, env, article, retained);
      }
    } else if (!messageVisible(box, article, focused))
      return finish(request, { ok: false, code: "unavailable" });
    return settle(request, env, article, retained);
  };
  const place = (request: NavigationRequest) => {
    const current = target(request);
    if (!current) return;
    const { env, box, article, focused } = current;
    const top = messagePosition(box, article, focused);
    if (top === undefined)
      return finish(request, { ok: false, code: "unavailable" });
    if (!observe(request)) return;
    env.position.toMessage(request.destination.messageId, {
      paused: true,
      top,
      hold: messageHeldOffset(box, article, focused),
    });
    if (!observe(request)) return;
    // Placement can mount another window whose measurements change the spacers.
    env.reveal(request.destination.messageId, () => commit(request));
  };
  const begin = (request: NavigationRequest) => {
    const env = latest.current;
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
    start: begin,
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
        place(request),
      );
    },
  };
}
