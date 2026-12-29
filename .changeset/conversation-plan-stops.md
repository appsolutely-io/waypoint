---
"@appsolutely-io/waypoint": patch
---

`client.stopPlan(planId)` records a Stop for the conversation shown when called. To stop a plan in that conversation, call it before switching away. Another conversation can use the same plan id independently, and returning to a stopped plan still prevents forward writes.
