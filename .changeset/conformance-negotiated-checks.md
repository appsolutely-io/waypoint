---
"@appsolutely-io/waypoint": patch
---

`waypoint-conformance` now sends its ordinary checks under the negotiated protocol and agreement, as real clients do, keeping unbound protocol 1.0 traffic as the separate `unbound 1.0 compatibility` scenario; it bounds every request (`requestTimeoutMs`, default 10 s) and the whole run (`runTimeoutMs`, default 5 min), so an unresponsive host fails with `request time limit` or `run time limit` instead of hanging the CLI. When the host issues agreements it also checks that a malformed agreement id is refused with 400, and that the conversation stream and the replies route are bound to the agreement.
