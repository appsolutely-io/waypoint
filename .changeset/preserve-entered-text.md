---
"@appsolutely-io/waypoint": patch
---

Suggestion buttons append to existing input instead of replacing it. An empty or whitespace-only composer is filled, existing trailing whitespace is kept, and the caret moves to the end without changing selected attachments or sending a message.

Drafts and unsettled messages survive conversation changes when storage fails or is not configured, including explicit clears and restored-file requirements. Returning retries unwritten storage operations and reports a continuing write failure in that conversation; it does not resend messages automatically. A newer draft written by another tab wins. Retained records and operations live only as long as the client and are released on dispose; reloads still need working storage. Fully written records are not kept in a second cache.
