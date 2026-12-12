---
"@appsolutely-io/waypoint": patch
---

The transcript's empty-conversation text, and a host's `emptyState` part, are now drawn only for a conversation that was read and holds nothing. They are no longer drawn beside a message that waits to send (with a host that does not answer with `client-message-ids`), for a conversation that is gone, or for one whose read failed.
