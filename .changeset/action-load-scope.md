---
"@appsolutely-io/waypoint": patch
---

Report action-code loading failures only in the conversation visit that invoked the action. Leaving and returning discards an old failure without replaying the action; a new action can load the code again.
