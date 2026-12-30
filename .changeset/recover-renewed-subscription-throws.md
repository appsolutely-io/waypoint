---
"@appsolutely-io/waypoint": patch
---

Recover the stream by itself when the subscription after a renewed agreement throws before its first callback, with the same delays, limit and visible end as at startup. A `refresh()` or `switchConversation()` that waits for such a renewal now returns the result of its read.
