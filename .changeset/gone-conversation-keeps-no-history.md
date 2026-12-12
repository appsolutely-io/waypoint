---
"@appsolutely-io/waypoint": patch
---

A paged conversation that reads as gone (404 or 410) now drops its history with its messages: the outline and "Load older messages" are no longer offered for it, and `snapshot.history` is cleared together with `snapshot.conversation`. An older page, or a `loadMessage` walk, that finishes after the conversation went missing no longer brings messages back or replaces the unavailable problem with a retryable one.
