---
"@appsolutely-io/waypoint": patch
---

Prevent an interrupted plan run from automatically stopping a different execution that the client has already observed. A Stop pressed by the user still targets the current record. `RunnerPorts.interrupted` receives the run's acceptance as an optional third argument; existing handlers keep working.
