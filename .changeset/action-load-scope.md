---
"@appsolutely-io/waypoint": patch
---

Report conversation action-code loading failures only in the visit that invoked the action. Leaving and returning discards an old failure, and a new action can load the code again. Favourite changes and flow-list requests can still report a failure after switching conversations.
