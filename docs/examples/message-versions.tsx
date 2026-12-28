// A host's message version controls, as `docs/message-versions.md`
// describes. A host imports from "@appsolutely-io/waypoint" and
// "@appsolutely-io/waypoint/react"; this copy imports the sources so the
// repository's tests run it as written.
import { useRef, useState } from "react";
import { createFormatter } from "../../src/react/i18n";
import { versionWalk } from "../../src/core/client";
import {
  useWaypointClient,
  defaultProblemText,
  type PartProps,
} from "../../src/react/ui";
const format = createFormatter();

interface ShownMessage {
  id: string;
  role: "user" | "assistant";
  status?: string;
  versionIndex?: number | null;
  versionCount?: number | null;
}
/** The `messageActions` part: Previous / Next version, Regenerate, Edit. */
export function MessageVersionActions({ data }: PartProps) {
  const client = useWaypointClient();
  const message = (data as { message?: ShownMessage } | undefined)?.message;
  // One call at a time from these buttons. The client also sends one
  // request (one stable clientReplyId) for identical calls in flight.
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  // Kept only while the message is shown: leaving drops the typed text.
  const [editing, setEditing] = useState<string>();
  const text = useRef(editing);
  text.current = editing;
  const [failure, setFailure] = useState<string>();
  const generation = useRef(0);
  if (!message) return null;
  const walk = versionWalk(message);
  // A reply still being written has nothing to act on yet.
  const unavailable = busy || message.status === "writing";
  const act = (call: () => Promise<void>) => {
    if (unavailable || running.current) return;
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
  // Unavailable buttons stay focusable, so a press never drops focus.
  const action = (label: string, off: boolean, run: () => Promise<void>) => (
    <button
      type="button"
      aria-disabled={off || undefined}
      onClick={() => {
        if (!off) act(run);
      }}
    >
      {label}
    </button>
  );
  if (editing !== undefined)
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!editing.trim()) return;
          const own = generation.current;
          const conversation = client.getSnapshot().conversationId;
          const current = () =>
            own === generation.current &&
            conversation === client.getSnapshot().conversationId;
          const previous = client.getSnapshot().problem;
          const failed = () => {
            if (!current()) return;
            const problem = client.getSnapshot().problem;
            setFailure(
              defaultProblemText(
                problem && problem !== previous
                  ? problem
                  : { code: "in-doubt", id: message.id },
                format,
              ).text,
            );
          };
          act(async () => {
            setFailure(undefined);
            try {
              const accepted = await client.editMessage(message.id, editing);
              if (accepted === false) failed();
              else if (current() && text.current === editing)
                setEditing(undefined);
            } catch {
              failed();
            }
          });
        }}
      >
        <textarea
          aria-label="Edit message"
          value={editing}
          onChange={(event) => {
            text.current = event.target.value;
            setEditing(event.target.value);
          }}
        />
        <p role="status">{failure ?? ""}</p>
        <button type="submit" aria-disabled={busy || !editing.trim()}>
          Send
        </button>
        <button
          type="button"
          onClick={() => {
            generation.current++;
            setEditing(undefined);
            setFailure(undefined);
          }}
        >
          Cancel
        </button>
      </form>
    );
  return (
    <div role="group" aria-label="Message versions">
      {walk ? (
        <>
          {action(
            "Previous version",
            unavailable || walk.previous === null,
            () => client.selectVersion(message.id, walk.previous!),
          )}
          <span>
            {walk.index} / {walk.count}
          </span>
          {action("Next version", unavailable || walk.next === null, () =>
            client.selectVersion(message.id, walk.next!),
          )}
        </>
      ) : null}
      {message.role === "assistant"
        ? action("Regenerate", unavailable, () => client.regenerate(message.id))
        : // Only a sent message is edited (a queued send is a pending row,
          // which gets no actions, and is withdrawn instead).
          action("Edit", unavailable, async () => {
            generation.current++;
            setFailure(undefined);
            setEditing(
              client
                .getSnapshot()
                .conversation?.messages.find((row) => row.id === message.id)
                ?.content ?? "",
            );
          })}
    </div>
  );
}
