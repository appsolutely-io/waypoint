import type { NavigationContext } from "./navigation";
import type { NavigationRequest } from "./navigation-requests";
import { visible } from "./navigation";
import { deepActiveElement, moveFocus } from "./focus";
import { messagePosition, messageVisible } from "./navigation-position";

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
    }
    if (!messageVisible(box, article, focused))
      return finish(request, { ok: false, code: "unavailable" });
    if (!observe(request)) return;
    request.committing = undefined;
    if (retained) env.recordFocus(request.source!);
    finish(request, {
      ok: true,
      focus: request.options.focus === "message" ? "message" : "preserved",
    });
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
