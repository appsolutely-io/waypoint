---
"@appsolutely-io/waypoint": patch
---

Keep a newer conversation read's reply status, text and steps separate from an older subscription attempt. Ignore unassociated ends on non-writing replies while retaining their normal refresh and read-only writing behavior.

Upgrading: keep `message.start.versionIndex` and read message versions consistent. There are no new protocol fields or public methods. An end cannot mark a finished, read-only answer as failed; explicitly report `status: "writing"` when a read-only reply is still being written.
