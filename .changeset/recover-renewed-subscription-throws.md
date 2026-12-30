---
"@appsolutely-io/waypoint": patch
---

Recover automatically when a renewed subscription throws before its first callback. Automatic renewals share the stream retry limit, including the first probe after coming online. If the client stays active, `refresh()` or `switchConversation()` waiting for that renewal returns its read result.
