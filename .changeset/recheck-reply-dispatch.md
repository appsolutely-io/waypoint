---
"@appsolutely-io/waypoint": patch
---

Recheck confirmation and Regenerate ownership immediately before calling the host, including after lazy loading and reply observers. A requested conversation switch, disposal, a replaced confirmation or a new reply attempt withdraws an unsent request. Regenerate keeps the version selected at its press across asynchronous preparation; recovery Retry uses the same checks. Other replies also recheck their conversation and client lifetime after notifying observers.

### Upgrading

No API or host adapter changes are required. `confirmPlan()`, `regenerate()` and recovery Retry continue to resolve without a value when nothing is sent; callers must not treat resolution alone as proof that the host received a request. A confirmation replaced after its press but before dispatch is no longer sent with its old token.
