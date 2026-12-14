---
"@appsolutely-io/waypoint": minor
---

Bind Stop to the conversation visit and reply version where it was pressed, require an agreement with reply-stop, and preserve stopped content on same or older numbered starts. A lower replica read no longer cancels a pending Stop. Until a Stop is handed to the transport the reply stays exactly as the host writes it; only the Stop control shows that stopping is under way. Switching, disposing, a successor reply, a read that no longer shows the reply, the reply ending before the hand-off, an agreement refusal, or a renegotiation without reply-stop cancels an unsent Stop, which returns the control to normal and reports no problem, since the host never received it. A Stop pressed while the reply ends is dropped without effect: the host's ending stays and a later start of that version shows as without Stop. Stop pressed during unresolved agreement replacement shows as stopping, sends nothing and is withdrawn when the replacement ends; once a replacement is negotiated, a new Stop can use it.

Adds `client.isStoppingReply()`, true from a Stop press until it is handed off or withdrawn; a `stopping` option on `replyRowView` whose stop action is marked `pending` and whose writing row key is `reply.stopping`; and the `chat.reply.stopping` and `reply.stopping` labels, shown on a busy, not pressable Stop button and said by the reply row's status.
