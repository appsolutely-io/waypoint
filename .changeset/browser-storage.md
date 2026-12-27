---
"@appsolutely-io/waypoint": minor
---

Add `createBrowserStorage({ scope })` to `/browser`. It keeps opaque strings in IndexedDB with atomic compare-and-set, strict write transactions and bounded operation waits. Scope identifies the server and account. `clear()` deletes that scope and rotates its generation on every call; new handles can use it again, while an already cleared handle rejects ordinary operations. Only `clear()` writes a generation. After clearing, other already-operating tabs must reload or replace both storage and client, even for a same-account sign-in. There is no storage-port dispose operation.

A shared open that times out rejects subsequent operations immediately until its native request settles; if it never settles, reload the page to recover storage. A transaction whose result is still unknown at the second deadline rejects, but may already have stored the text.
