---
"@appsolutely-io/waypoint": minor
---

React plan confirmation expiry and rate-limit Retry waits use the client's injected clock for both eligibility and timer scheduling, including the renderer-neutral hooks. A different browser date no longer disables a valid confirmation or enables an expired one.

### Upgrading

- `WaypointClient` requires a read-only `clock: PlatformPorts["clock"]` property. Clients returned by `createWaypointClient` expose their configured clock automatically; structural custom clients and test doubles must supply their client's `now`, `setTimeout` and `clearTimeout` port.
- Tests that advance browser time to expire confirmations or end Retry waits must instead advance the injected client clock. Display-only browser animations and input scheduling still use the browser scheduler.
