---
"@appsolutely-io/waypoint": minor
---

Add `createBrowserStorage({ scope })` to `/browser`. It keeps opaque strings in IndexedDB with atomic compare-and-set, strict write transactions and bounded operation waits. Scope identifies the server and account. `clear()` deletes that scope and rotates its generation on every call; new handles can use it again, while an already cleared handle rejects ordinary operations. There is no storage-port dispose operation.
