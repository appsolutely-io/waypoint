---
"@appsolutely-io/waypoint": patch
---

After a successful plan step, the runner can wait up to five seconds after its first read for the step's outcome to appear before interrupting. While it waits, checks that still show a running plan without the outcome leave the displayed plan alone. Hosts should make the outcome readable immediately and must do so within three seconds while the plan is running, including for Undo steps.
