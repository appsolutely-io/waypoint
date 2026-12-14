---
"@appsolutely-io/waypoint": minor
---

Bind Stop to the conversation visit and reply version where it was pressed, require an agreement with reply-stop, and preserve stopped content on same or older numbered starts. A lower replica read no longer cancels a pending Stop. Until a Stop is handed to the transport the reply stays exactly as the host writes it; only the Stop control shows that stopping is under way. Switching, disposing, a successor reply, a read that no longer shows the reply, the reply ending before the hand-off, or the start of an agreement negotiation cancels an unsent Stop, which returns the control to normal and reports no problem, since the host never received it. A Stop pressed while the reply ends is dropped without effect: the host's ending stays and a later start of that version shows as without Stop. While a replacement agreement is negotiated there is no Stop: it is neither offered nor sent, also not through `client.reply()`. Once the negotiation is answered, fails or runs out of time, Stop is offered again where the agreement then held includes reply-stop and the reply shows as being written, which for a status that only the stream gave takes the next conversation read. A Stop pressed under an agreement the host refuses can fail; the client reports that and does not send it again.

Adds `client.isStoppingReply()`, true from a Stop press until it is handed off or withdrawn; a `stopping` option on `replyRowView` whose stop action is marked `pending` and whose writing row key is `reply.stopping`; and the `chat.reply.stopping` and `reply.stopping` labels, shown on a busy, not pressable Stop button and said by the reply row's status. A host with its own message catalogue adds both labels, since a key the catalogue lacks shows as the key itself; a custom reply row passes `stopping: client.isStoppingReply()` to `replyRowView`.

When a `ConfirmSheet` outside a chat, or a form popup, closes and the control focused before it opened can no longer take focus, focus returns to the nearest focusable ancestor that control had, provided that ancestor is in a chat still on the page. So a sheet that covers a pressed Stop which then goes away returns focus to the reply's controls instead of the page body. In the host's own page nothing changes: focus is not moved to a container there. A drawer in a chat still returns it to its own destination, otherwise to the transcript.

In an overdue reply row, Stop is now the last action, after Regenerate or Retry and Keep waiting. When a negotiation hides it, no other button moves into its place.

### Upgrading

- A host that answers `reply-stop` issues an `agreementId` in its negotiation answer. Without one the chat shows no Stop, and nothing reports why.
- Custom `WaypointClient` implementations, wrappers and typed test doubles add the required `isStoppingReply(): boolean`; one that marks a reply stopped at once returns `false`.
- `client.reply({ kind: "stop", … })` is no longer sent without an agreement that includes `reply-stop`, nor while a replacement agreement is negotiated. It resolves to `false` (`replyOutcome` to `{ accepted: false }`) and reports no problem, so code that sends Stop itself checks `client.canStopReply()` first.
- A reply turns `stopped` when the Stop is handed to the transport, not before `stopReply()` returns. Code and tests that read the status right after the call wait for it, for example by awaiting the promise `stopReply()` returns.
- A custom reply row passes `stopping: client.isStoppingReply()` to `replyRowView` and draws an action whose `pending` is `true` as busy and not pressable (`aria-busy`, `aria-disabled`).
- Code that takes the actions of an overdue, partly written reply from `replyRowView` by position finds Stop last, not first; look actions up by `id`.
- Complete catalogues and formatters add the keys `chat.reply.stopping` and `reply.stopping`, both "Stopping…" in English.
