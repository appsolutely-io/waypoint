---
"@appsolutely-io/waypoint": minor
---

With a host that answers with `client-message-ids`, the transcript draws the reply a send waits for from the send on. A sent message stays drawn, marked "Sent", until a read holds its stored copy, where before it disappeared until the read. At the end of the transcript a waiting placeholder, an assistant article with the waiting words or the host's label in its bubble, stands for the reply; the reply takes it over in place when it starts, so the bubble does not move or change size. A streamed `message.start` carrying the sent message's `clientMessageId` is drawn in place of its Sent message or failed row, so the text shows once. A host that does not answer with the capability sees the previous behaviour.

### Upgrading

- Bubble slots and parts also receive `{ reply }` (`phase`, `overdue`, `label?`) for an awaited reply before it starts; handle it, for example `if ("reply" in data) return props.children;` to keep the default.
- The waiting and host-busy words now show in that bubble and stay in the reply row for assistive technology only; overdue words and actions stay visible there. The first send in an empty conversation hides the empty state, and `aria-setsize` counts the placeholder.
- The feed gains `article[data-role="assistant"][data-reply-placeholder]`, with no `data-message-id`, while a reply is awaited; code or tests that take the last assistant article as the reply should select `article[data-message-id]`. A server render, and the first client render that hydrates it, draw no placeholder.
- A `client.reply` with `kind: "message"` is drawn from the send on too, as sending and then Sent, with `data-pending-id` set to its `clientMessageId`. It keeps no outbox row, so a refusal removes it and reports the problem rather than leaving a failed row.
- A stored message's body with no text now draws an empty `.wp-markdown` instead of "Loading" or the failure notice.
- `PartPending` gains `status` (`"sending" | "uploading" | "failed" | "sent"`); code that builds `PartPending` by hand must add it. A Sent message has the new message key `chat.pendingSent` and `data-pending-status="sent"`; a catalogue of its own must add the key.
- A reply in progress is drawn once, at the end of the transcript after any pending message, until a read holds it ended or a read issued after its start drops it.
- The new `writingIndicator` part receives `data.phase: "writing" | "waiting" | "expected"`; a replacement must handle all three because it can receive the awaited reply before a writer exists. This part was absent from `0.2.0-next.0`.
