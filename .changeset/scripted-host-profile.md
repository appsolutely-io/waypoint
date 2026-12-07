---
"@appsolutely-io/waypoint": patch
---

The scripted host from `/testing` now treats the same reply with its object keys in another order as a replay instead of a conflict, and takes an opt-in `{ profile: "negotiated" }` that negotiates as a conforming host, so a test client can reach Stop; the default `legacy` profile negotiates as before.
