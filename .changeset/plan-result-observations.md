---
"@appsolutely-io/waypoint": patch
---

`plans.onRecord` can report a plan result the runner read and the screen did not adopt, including results read after Stop or while another plan is visible. Observations may repeat, concern a different plan or be older than the screen. Check plan id and digest. Echoing to `setPlan` can reopen a hidden plan.
