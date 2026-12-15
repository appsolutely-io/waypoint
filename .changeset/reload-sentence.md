---
"@appsolutely-io/waypoint": patch
---

Say what to do when Retry does not bring a missing part of the chat. After a Retry fails, "If it keeps failing, reload the page." stands beside it, and it is read out after every Retry that fails. A browser that does not ask again for code it could not load, a deployment that removed the old files, and code that stops while it starts all need that reload. A Retry that fails shows that it is loading for half a second first, so the same sentence is read again; one that succeeds is not delayed.

### Upgrading

A host that passes its own `format` words one more key: `chat.reloadPage`.
