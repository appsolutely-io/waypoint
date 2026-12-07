---
"@appsolutely-io/waypoint": patch
---

`defineSkinContract` now checks that Enter sends the draft exactly once and that Shift+Enter sends nothing, and `defineOverrideContract` checks that a replacement composer and extra panel are rendered, so a skin that breaks either no longer passes. The README and the protocol guide now quote the size limits in `.size-limit.cjs` and say that the `./hooks` entry is published and graph-checked but not yet verified on a device.
