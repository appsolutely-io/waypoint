---
"@appsolutely-io/waypoint": minor
---

Reset local editor drafts, copy and rating results, action reservations, tool-step expansion and drawers on a new conversation visit without replacing surviving elements or losing their focus, scroll position or host-owned values. Host renderers and primitives keep their state through visits and restart only for another client. Late interface actions cannot update another visit. Form material remains with its client. Conversation lists discard previous filters, rows, topics and errors when their source or client changes; selecting the same conversation again does not reread the list or discard its Retry. When a replacement removes the focused control, including in a later render, preserve the keyboard's place in the new list or the transcript without restoring old input or taking focus from a surviving control. Moving focus elsewhere ends a pending removal handoff immediately.

### Upgrading

Keep a conversation source object in a constant or a memo while access is unchanged. Passing a new source object now restarts its list and topic filter, including when a new list is loading or fails. Replace the object when access changes.

Keep the client passed to `WaypointProvider` stable for the lifetime of the same owner, including fake clients in host tests; pass another actual client object only to replace that owner.
