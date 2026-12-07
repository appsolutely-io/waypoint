---
"@appsolutely-io/waypoint": minor
---

`defineSkinContract` now checks that Enter sends the draft once, with no second delivery within about 100 ms, and that nothing is sent within about 100 ms after Shift+Enter; it needs real timers. `defineOverrideContract` now checks that a replacement composer and extra panel are rendered. A skin that breaks either no longer passes. The README and the protocol guide now quote the size limits in `.size-limit.cjs` and say that the `./hooks` entry is published and graph-checked but not yet verified on a device.
