---
"@appsolutely-io/waypoint": minor
---

Keep local message controls, form material and asynchronous interface updates with the client and conversation visit that created them. Conversation lists discard previous filters, rows, topics and errors when their source or client changes. When a replacement removes the focused control, including in a later render, preserve the keyboard's place in the new list or the transcript without restoring old input or taking focus from a surviving control. Moving focus elsewhere ends a pending removal handoff immediately.

### Upgrading

Keep a conversation source object in a constant or a memo while access is unchanged. Passing a new source object now restarts its list and topic filter, including when a new list is loading or fails. Replace the object when access changes.

Keep the client passed to `WaypointProvider` stable for the lifetime of the same owner, including fake clients in host tests; pass another actual client object only to replace that owner.
