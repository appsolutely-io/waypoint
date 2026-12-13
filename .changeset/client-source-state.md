---
"@appsolutely-io/waypoint": minor
---

Isolate local editor drafts, copy and rating results, action reservations, tool-step expansion, drawers and host renderer state by the actual client object. Retire the previous client's callbacks and late results before layout effects can use the replacement. Keep the existing conversation navigation behavior within one client. Form material remains with its client. A new conversation source or client restarts the list, its host primitives, topic filter, discovered topics, rows and errors; selecting the same conversation again retains a stable list and its Retry. When replacement removes a focused control, including in a later render, keep focus in the new list or transcript without restoring old input or moving it from a surviving control. A deliberate focus move ends a pending removal handoff immediately.

### Upgrading

Keep a conversation source object in a constant or a memo while access is unchanged. Passing a new source object now restarts its list and topic filter, including when a new list is loading or fails. Replace the object when access changes.

Keep the client passed to `WaypointProvider` stable for the lifetime of the same owner, including fake clients in host tests; pass another actual client object only to replace that owner.
