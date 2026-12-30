---
"@appsolutely-io/waypoint": patch
---

`client.readPlan(id)` reopens a previously seen protected plan even when the host returns the same revision or an older one. The panel shows the latest record this client accepted for that plan, including after returning to the conversation.
