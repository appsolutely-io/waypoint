---
"@appsolutely-io/waypoint": patch
---

A host that passed plan conformance before may now fail with `plan-changed`. Keep the confirmed digest on readable final plan records reporting execution or its result, and keep the first runnable digest on Undo records. A later correct read does not erase a changed or missing digest. A plan awaiting fresh confirmation is not itself a digest failure, but the suite does not confirm it again. Legacy Resume is unchanged.
