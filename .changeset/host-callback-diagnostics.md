---
"@appsolutely-io/waypoint": patch
---

Report application callback failures through guarded `console.error` as `Waypoint <name> failed`, without changing delivery, cleanup or caller rejection behavior; the full rule is in the Host callback failures section of `docs/reply-protocol.md`.

### Upgrading

Expect console diagnostics for callback failures that were previously silent, and fix the named application callback. A rejecting native Promise that the core observes now counts as handled, so it no longer raises an unhandled-rejection event.
