---
"@appsolutely-io/waypoint": minor
---

`defineSkinContract` now checks that nothing is sent within about 100 ms after Shift+Enter, and that Enter then sends the text in the field once, with no other delivery within about 100 ms; that text differs from the one present at Shift+Enter, so a late Shift+Enter send is caught. The window runs on the real `setTimeout`, so a suite that fakes timers still reaches its end. `defineOverrideContract` now checks that a replacement composer and extra panel are rendered. A skin that breaks either no longer passes. The README and the protocol guide now quote the size limits in `.size-limit.cjs` and say that the `./hooks` entry is published and graph-checked but not yet verified on a device.
