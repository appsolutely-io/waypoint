---
"@appsolutely-io/waypoint": patch
---

Close acquired preview resources when initialization fails, including a client and its reply stream when the mock scripting request is rejected after startup. Retrying the local preview no longer retains the failed attempt's stream. No host changes are required.
