---
"@appsolutely-io/waypoint": patch
---

After a successful plan step, the runner can wait up to five seconds after its first read for the step's outcome to appear before interrupting. While it waits, checks that still show the same running execution without the outcome leave the displayed plan alone. After initial authorization, every execution read checks for a mismatch when both execution IDs are known. A mismatch interrupts the active run with `plan-changed` before another step is sent or an outcome from that record counts as proof, unless a local Stop or, on reads before a write (including after step-up), a failed renewal takes precedence. Hosts should make the outcome readable immediately and must do so within three seconds while the plan is running, including for Undo steps. The conformance suite fails forward and refusal scenarios that report `attribution-missing`, even if the plan later reads `completed`.
