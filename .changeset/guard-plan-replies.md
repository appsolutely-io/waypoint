---
"@appsolutely-io/waypoint": patch
---

An Undo retry or Resume reply that arrives while the plan is read-only now leaves its controls locked. If the read after an agreement change failed, call `readPlan()` to check the result before trying another action.
