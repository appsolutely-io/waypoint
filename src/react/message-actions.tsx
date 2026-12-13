// The default actions under each message: copy, regenerate, edit and
// resend, and feedback. A lazy chunk, loaded with the first message; a
// host's `messageActions` part replaces it.
import { useContext, useEffect, useId, useRef } from "react";
import type { FocusOrigin } from "./focus";
import { ChatFocusContext, focusFor } from "./chat-focus";
import type { Message } from "../protocol/generated";
import { versionWalk, type WaypointClient } from "../core/client";
import { rateable } from "../core/reply-recovery";
import { addMessages } from "./i18n";
import { replyEnglish, replySimplifiedChinese } from "./reply-messages";
import { context } from "./ui";
import { useOwnedState, useVisit, useWaypointSelector } from "./headless";

addMessages(replyEnglish, replySimplifiedChinese);
type Rating = "positive" | "negative";
export function MessageActions({
  client,
  message,
}: {
  client: WaypointClient;
  message: Message;
}) {
  const { format: t, primitives: ui } = context();
  const canRegenerate = useWaypointSelector(
    () => client.canRegenerate?.(message.id) ?? client.canChangeVersions(),
    Object.is,
    client,
  );
  const visit = useVisit(client);
  const B = ui.button;
  const id = `wp${useId().replace(/[^\w-]/g, "")}`;
  const field = useRef<HTMLTextAreaElement>(null);
  // What the last Copy did, said in the status beside the buttons.
  const [copied, setCopied] = useOwnedState<
    "copied" | "copyFailed" | undefined
  >(visit, undefined);
  const [editing, setEditing] = useOwnedState<string | undefined>(
    visit,
    undefined,
  );
  const [rating, setRating] = useOwnedState<Rating | undefined>(
    visit,
    undefined,
  );
  // One call at a time from these buttons; the client also sends one
  // request for identical calls in flight.
  const [busy, setBusy] = useOwnedState(visit, false);
  const focus = useContext(ChatFocusContext);
  // The press that opened or closed the editor: focus follows it there.
  const pressed = useRef<FocusOrigin>(undefined);
  const press = (action: string, value?: string) => {
    if (!visit.current()) return;
    pressed.current = focus?.originFor(action);
    setEditing(value);
  };
  useEffect(() => {
    if (!pressed.current) return;
    const origin = pressed.current;
    pressed.current = undefined;
    focusFor(
      focus,
      editing !== undefined
        ? field.current
        : document.getElementById(`${id}-edit`),
      { origin, owner: focus?.owner() ?? "" },
    );
  }, [editing, focus, id]);
  // A reply still being written has nothing to act on yet.
  if (message.status === "writing") return null;
  const act = (call: () => Promise<unknown>) => {
    if (busy || !visit.current()) return;
    setBusy(true);
    // The client reports a failed call itself; this only ends the wait.
    void call()
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  const reply = message.role === "assistant";
  if (editing !== undefined)
    return (
      <form
        data-message-edit=""
        onSubmit={(event) => {
          event.preventDefault();
          // Taken in the press: by the end of the call it is gone.
          const origin = focus?.originFor("message-edit-send");
          if (editing.trim())
            act(async () => {
              await client.editMessage(message.id, editing);
              if (!visit.current()) return;
              pressed.current = origin;
              setEditing(undefined);
            });
        }}
      >
        <ui.textarea
          label={t("chat.message.editLabel")}
          value={editing}
          inputRef={field}
          onChange={setEditing}
        />
        <button type="submit" aria-disabled={busy || !editing.trim()}>
          {t("chat.message.resend")}
        </button>
        <B onPress={() => press("message-edit-cancel")}>{t("chat.cancel")}</B>
      </form>
    );
  const rate = (value: Rating, label: "good" | "bad") => (
    <B
      aria-pressed={rating === value}
      aria-disabled={busy}
      onPress={() =>
        act(async () => {
          if ((await client.sendFeedback(message.id, value)) && visit.current())
            setRating(value);
        })
      }
    >
      {t(label === "good" ? "chat.message.good" : "chat.message.bad")}
    </B>
  );
  const walk =
    message.role !== "notice" && client.canChangeVersions()
      ? versionWalk(message)
      : null;
  // A reply the host ended unfinished is not an answer: nothing to copy or
  // rate, and the reply row's Retry already asks for it again. Its other
  // versions can still be walked to.
  const ended =
    reply && (message.status === "failed" || message.status === "unavailable");
  if (ended && !walk) return null;
  // An end of the walk stays focusable and does nothing.
  const step = (to: number | null, label: "previous" | "next") => (
    <B
      label={t(
        label === "previous" ? "chat.message.previous" : "chat.message.next",
      )}
      aria-disabled={busy || to === null}
      onPress={() => {
        if (to !== null) act(() => client.selectVersion(message.id, to));
      }}
    >
      {label === "previous" ? "‹" : "›"}
    </B>
  );
  return (
    <div role="group" aria-label={t("chat.message.actions")}>
      {walk ? (
        <span data-version-walk="">
          {step(walk.previous, "previous")}
          <span aria-hidden="true">
            {walk.index}/{walk.count}
          </span>
          <span className="wp-sr-only">
            {t("chat.message.version", {
              index: walk.index,
              count: walk.count,
            })}
          </span>
          {step(walk.next, "next")}
        </span>
      ) : null}
      {ended ? null : (
        <B
          onPress={() => {
            // A missing clipboard or a refused write is said, never silent.
            if (!visit.current()) return;
            const write = navigator.clipboard?.writeText(message.content);
            if (!write) setCopied("copyFailed");
            else
              void write.then(
                () => {
                  if (visit.current()) setCopied("copied");
                },
                () => {
                  if (visit.current()) setCopied("copyFailed");
                },
              );
          }}
        >
          {t("chat.message.copy")}
        </B>
      )}
      {ended || message.role === "notice" ? null : (
          reply ? canRegenerate : client.canChangeVersions()
        ) ? (
        reply ? (
          <B
            aria-disabled={busy}
            onPress={() => act(() => client.regenerate(message.id))}
          >
            {t("chat.message.regenerate")}
          </B>
        ) : (
          <B
            id={`${id}-edit`}
            onPress={() => press("message-edit", message.content)}
          >
            {t("chat.message.edit")}
          </B>
        )
      ) : null}
      {rateable(message) && client.canSendFeedback() ? (
        <>
          {rate("positive", "good")}
          {rate("negative", "bad")}
        </>
      ) : null}
      <span role="status">{copied ? t(`chat.message.${copied}`) : ""}</span>
    </div>
  );
}
