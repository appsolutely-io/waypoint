---
"@appsolutely-io/waypoint": patch
---

The recovery panel no longer shows the disabled Undo selected steps and Continue actions for plans under review after a run or reopened after leaving; only supported recovery actions appear. The `"undoSelected"` and `"continue"` action ids (`DeprecatedActionId`) and the `chat.recovery.undoSelected`, `chat.recovery.continue` and `chat.recovery.notAvailableYet` message keys (`DeprecatedRecoveryMessageKey`) are deprecated; in development, pressing those ids through `usePlanView().press` or formatting those keys logs a one-time warning.
