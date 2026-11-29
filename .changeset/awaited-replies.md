---
"@appsolutely-io/waypoint": minor
---

With a host that answers with `client-message-ids`, the client waits on each sent message until a read shows its reply: `replyState` follows the last message this client sent while it waits, and Retry then acts on that message only. A host that does not answer with the capability sees the previous behaviour.

### Upgrading

- `ClientSnapshot` gains the optional `awaitedReplies`, `unreadReplies` and `replying`, present only under `client-message-ids`; an answered `AwaitedReply` names the assistant message that answered it in `answeredBy`. `PendingSend.streamedAs` and `AwaitedReply.streamedAs` (optional) name a streamed message that stands for that send, until the first read whose messages include it (an outline entry alone does not count) or that drops it, or until the conversation changes or the capability is dropped; a transcript that draws `snapshot.pending` itself should draw that message in place of the row that carries it.
- While the last message this client sent waits for its reply, `replyState` follows that message (waiting on its own clock from its acceptance, or the host's deadline for its copy, then overdue), not the conversation's earlier failure. That message counts as answered once a read shows an assistant message after it in its turn, as failed only while the latest read issued after the latest reply start reports it, and as ended once a read holds any user message after it or reports the turn complete with that message last; the row then follows the conversation. While an assistant message is being written `replyState` is `writing` even if a send is pending.
- Keep waiting applies to the waiting send shown in the row and survives its read.
- `editMessage`, `regenerate`, Resend and `client.reply` with `kind: "message"` made during another of these or a send go after it and its read; meanwhile `send` returns `false`, `retry` resolves without sending and Retry is disabled (`replying` is true). Answers (card, confirm, tool-result, form-fill) and Stop are not affected. A request holds this only until it settles or the conversation changes.
- Waiting sends are cleared when the conversation becomes unavailable.
- `TransportPort.send` receives an optional fourth argument, `signal`, for a `client.reply` with `kind: "message"` under `client-message-ids` only, the one reply that holds the gate. It is aborted when the conversation is left, a revisit of the current one included, and an answer that arrives after that resolves `false` and changes nothing. Every other reply is sent without it and resolves as before. A transport may cancel the request with it; `createHttpTransport` does not forward it.
