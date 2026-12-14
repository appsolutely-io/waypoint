---
"@appsolutely-io/waypoint": minor
---

Isolate local editor drafts, copy and rating results, action reservations, tool-step expansion, and drawers by the actual client object; message rows, widgets, the plan, reply controls, the file picker and the conversation list are mounted again with the host renderers inside them. Retire the previous client's late results within the replacement, and the kept card answers, Copy, rating, Regenerate, reply Stop and Retry, plan confirmation and recovery, and refresh presses that would still act for it. Other kept presses still act for the client they were made for, as before: Send, a suggestion, a failed message's Retry, Withdraw and Dismiss, a restored message's Edit and Discard, Load older messages and the Retry in its place after older messages failed to load, an outline entry on a page not yet loaded, the flow tabs, a saved request's Run and favourite, the Retry of that list, the chat's own Stop for a plan, and choosing a conversation. A kept Conversations press acts on the chat that is shown, so it opens the new client's drawer. A client given to a nested chat or to a hook decides this alone, whatever client a provider around it shows. Keep the existing conversation navigation behavior within one client. Form material remains with its client. A new conversation source or client restarts the list, its host primitives, topic filter, discovered topics, rows and errors; selecting the same conversation again retains a stable list and its Retry. When replacement removes a focused control, including in a later render, keep focus in the new list or transcript without restoring old input or moving it from a surviving control.

### Upgrading

Keep a conversation source object in a constant or a memo while access is unchanged. Passing a new source object now restarts its list and topic filter, including when a new list is loading or fails. Replace the object when access changes.

Keep the client passed to `WaypointProvider` stable for the lifetime of the same owner, including fake clients in host tests; pass another actual client object only to replace that owner.
