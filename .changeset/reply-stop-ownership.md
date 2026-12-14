---
"@appsolutely-io/waypoint": patch
---

Bind Stop to the conversation visit and reply version where it was pressed, require an agreement with reply-stop, and preserve stopped content on same or older numbered starts. A lower replica read no longer cancels a pending Stop. Switching, disposing, a successor reply, a read that no longer shows the reply, an agreement refusal, or a renegotiation without reply-stop cancels an unsent Stop and restores the host's latest status and text together without changing a successor; such a Stop reports no problem, since the host never received it. Stop pressed during unresolved agreement replacement sends nothing; once a replacement is negotiated, a new Stop can use it.
