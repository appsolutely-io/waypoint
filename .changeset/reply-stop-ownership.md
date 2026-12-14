---
"@appsolutely-io/waypoint": minor
---

Bind Stop to the conversation visit and reply version where it was pressed, require an agreement with reply-stop, and preserve stopped content on same or older numbered starts. A lower replica read no longer cancels a pending Stop. Until a Stop is handed to the transport the reply stays exactly as the host writes it; only the Stop control shows that stopping is under way. Switching, disposing, a successor reply, a read that no longer shows the reply, an agreement refusal, or a renegotiation without reply-stop cancels an unsent Stop, which returns the control to normal and reports no problem, since the host never received it. Stop pressed during unresolved agreement replacement sends nothing; once a replacement is negotiated, a new Stop can use it.

Adds `client.isStoppingReply()`, true from a Stop press until it is handed off or withdrawn; a `stopping` option on `replyRowView` whose stop action is marked `pending`; and the `chat.reply.stopping` label, shown on a busy, not pressable Stop button.
