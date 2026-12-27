---
"@appsolutely-io/waypoint": patch
---

Contain and report every snapshot subscriber and event observer exception, so other listeners and client work continue, including direct calls that previously threw or rejected because of their own subscriber. Watch the `Waypoint subscribe failed` and `Waypoint on failed` console diagnostics and fix the callback; other host callback failure behavior is unchanged except for frames waiting for read handlers to load. If a platform callback throws while publishing or handling those queued frames, the client finishes the queue and handles a stream failure instead of leaving an unhandled rejection. Queued frames preserve arrival order during reentrant delivery, and an exhausted binding stays unavailable. A processing failure in a frame held before the first conversation read reports a Problem without reconnecting, unless that frame subsequently waits for read handlers to load and joins their queue.
