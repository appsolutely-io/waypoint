---
"@appsolutely-io/waypoint": patch
---

Contain and report every snapshot subscriber and event observer exception, so other listeners and client work continue, including direct calls that previously threw or rejected because of their own subscriber. Watch the `Waypoint subscribe failed` and `Waypoint on failed` console diagnostics and fix the callback; other host callback failure behavior is unchanged except during held-frame handling. If a platform callback throws while a held frame is handled, the client treats it as a stream failure instead of leaving an unhandled rejection.
