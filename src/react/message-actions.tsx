// The default actions under each message: copy, regenerate, edit and
// resend, and feedback. A lazy chunk, loaded with the first message; a
// host's `messageActions` part replaces it.
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { FocusOrigin } from "./focus";
import { ChatFocusContext, focusFor } from "./chat-focus";
import type { Message, Problem } from "../protocol/generated";
import { asProblem } from "../core/problem";
import { problemView } from "./problem-view";
import { messageEdits } from "./message-edits";
import { versionWalk, type WaypointClient } from "../core/client";
import { editProblems } from "../core/client-visit";
import { rateable } from "../core/reply-recovery";
import { addMessages } from "./i18n";
import { replyEnglish, replySimplifiedChinese } from "./reply-messages";
import { context } from "./provider-context";
import { isReplaced, useWaypointSelector } from "./headless";

addMessages(replyEnglish, replySimplifiedChinese);
type Rating = "positive" | "negative";
export function MessageActions({
  client,
  message,
}: {
  client: WaypointClient;
  message: Message;
}) {
  const { format: t, primitives: ui, period, problemText } = context();
  const canRegenerate = useWaypointSelector(
    () => client.canRegenerate?.(message.id) ?? client.canChangeVersions(),
    Object.is,
    client,
  );
  const B = ui.button;
  const id = `wp${useId().replace(/[^\w-]/g, "")}`;
  const field = useRef<HTMLTextAreaElement>(null);
  // What the last Copy did, said in the status beside the buttons.
  const [copied, setCopied] = useState<"copied" | "copyFailed">();
  const conversation = useWaypointSelector(
    (snapshot) => snapshot.conversationId,
    Object.is,
    client,
  );
  const memory = messageEdits(client);
  const editKey = JSON.stringify([conversation, message.id]);
  const draft = useSyncExternalStore(
    memory.subscribe,
    () => memory.get(editKey),
    () => memory.get(editKey),
  );
  const editing = draft?.text;
  const editFailure = draft?.failure;
  useLayoutEffect(() => {
    if (editFailure) memory.showProblem(editFailure);
  }, [editFailure, memory]);
  const running = useRef(false);
  const [ratings, setRatings] = useState(
    () => new Map<number | undefined, Rating>(),
  );
  const content = useRef({ value: message.content });
  if (content.current.value !== message.content) {
    content.current = { value: message.content };
    if (ratings.has(undefined))
      setRatings((values) => {
        const next = new Map(values);
        next.delete(undefined);
        return next;
      });
  }
  const rating = ratings.get(message.versionIndex);
  // One call at a time from these buttons; the client also sends one
  // request for identical calls in flight.
  const [busy, setBusy] = useState(false);
  const focus = useContext(ChatFocusContext);
  // The press that opened or closed the editor: focus follows it there.
  const pressed = useRef<FocusOrigin>(undefined);
  const press = (action: string, value?: string) => {
    pressed.current = focus?.originFor(action);
    memory.set(
      editKey,
      value === undefined ? undefined : { text: value, generation: {} },
    );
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
    if (running.current || isReplaced(period)) return;
    running.current = true;
    setBusy(true);
    // The client reports a failed call itself; this only ends the wait.
    void call()
      .catch(() => {})
      .finally(() => {
        running.current = false;
        setBusy(false);
      });
  };
  const reply = message.role === "assistant";
  if (editing !== undefined)
    return (
      <form
        data-message-edit=""
        onSubmit={(event) => {
          event.preventDefault();
          if (!draft || draft.pending || !editing.trim()) return;
          const origin = focus?.originFor("message-edit-send");
          const current = () =>
            !isReplaced(period) &&
            client.getSnapshot().conversationId === conversation;
          act(async () => {
            const previous = client.getSnapshot().problem;
            memory.set(editKey, {
              ...draft,
              failure: undefined,
              pending: true,
            });
            let failure: Problem | undefined;
            let accepted = false;
            try {
              const call = client.editMessage(message.id, editing);
              accepted = (await call) !== false;
              if (!accepted) {
                const snapshot = client.getSnapshot();
                // The library keeps the problem of each promise it made. For
                // any other, as when the host replaced the method, a new
                // problem in the same conversation is taken for this edit's.
                const problem = editProblems.has(call)
                  ? editProblems.get(call)
                  : snapshot.conversationId === conversation &&
                    snapshot.problem !== previous &&
                    snapshot.problem;
                // Nothing was reported, as when the conversation was left
                // meanwhile: the host may have accepted the edit, or it was
                // never sent because the actions were still loading.
                failure = problem || { code: "in-doubt", id: message.id };
              }
            } catch (error) {
              failure = asProblem(error, message.id);
            }
            const kept = memory.get(editKey);
            if (kept?.generation !== draft.generation) return;
            if (accepted && kept.text === editing) {
              if (current()) pressed.current = origin;
              memory.set(editKey, undefined);
            } else {
              memory.set(editKey, { ...kept, pending: undefined, failure });
            }
          });
        }}
        data-wp-owned=""
      >
        <ui.textarea
          label={t("chat.message.editLabel")}
          value={editing}
          inputRef={field}
          describedBy={editFailure ? `${id}-edit-reason` : undefined}
          onChange={(text) => {
            if (draft) memory.set(editKey, { ...draft, text });
          }}
        />
        <p id={`${id}-edit-reason`} role="status" data-wp-owned="">
          {editFailure
            ? (problemText?.(editFailure)?.text ??
              t(problemView(editFailure).key))
            : ""}
        </p>
        <button
          type="submit"
          aria-disabled={busy || !!draft?.pending || !editing.trim()}
          data-wp-owned=""
        >
          {t("chat.message.resend")}
        </button>
        <B onPress={() => press("message-edit-cancel")}>{t("chat.cancel")}</B>
      </form>
    );
  const rate = (value: Rating, label: "good" | "bad") => (
    <B
      aria-pressed={rating === value}
      aria-disabled={busy}
      onPress={() => {
        const index = message.versionIndex;
        const ratedContent = content.current;
        act(async () => {
          if (await client.sendFeedback(message.id, value)) {
            if (
              isReplaced(period) ||
              (index === undefined && ratedContent !== content.current)
            )
              return;
            setRatings((values) => new Map(values).set(index, value));
          }
        });
      }}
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
    <div role="group" aria-label={t("chat.message.actions")} data-wp-owned="">
      {walk ? (
        <span data-version-walk="" data-wp-owned="">
          {step(walk.previous, "previous")}
          <span aria-hidden="true" data-wp-owned="">
            {walk.index}/{walk.count}
          </span>
          <span className="wp-sr-only" data-wp-owned="">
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
            if (isReplaced(period)) return;
            const write = navigator.clipboard?.writeText(message.content);
            if (!write) setCopied("copyFailed");
            else
              void write.then(
                () => setCopied("copied"),
                () => setCopied("copyFailed"),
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
      <span role="status" data-wp-owned="">
        {copied ? t(`chat.message.${copied}`) : ""}
      </span>
    </div>
  );
}
