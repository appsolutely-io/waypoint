---
"@appsolutely-io/waypoint": patch
---

Recheck a reply recovery offer after waiting for other requests, lazy actions and client readiness. A withdrawn or replaced offer sends nothing and leaves a fresh offer available to a later press; a recovery already dispatched keeps running.

### Upgrading

No adapter changes are required. A queued Retry or Regenerate now ends without dispatch when the host no longer offers the same recovery episode, kind and target.
