---
"@appsolutely-io/waypoint": patch
---

Keep expired plan confirmations unavailable after backwards clock steps, and treat invalid clock readings or confirmation expiry values as expired without scheduling deadline timers. Document that injected clocks return Unix epoch milliseconds.
