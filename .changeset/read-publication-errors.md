---
"@appsolutely-io/waypoint": patch
---

Keep successful conversation reads loaded when a snapshot subscriber throws during publication, including paged reads, the read's persistence publication, the release of frames held while a form-fill read ran, and the retry of an intent waiting for sign-in (a platform clock or connectivity reading that throws there leaves the intent waiting for the user's Retry). Report each failing invocation through the guarded console reporter and continue notifying the other subscribers. Delivery acceptance, outbox removal and the adopted conversation remain authoritative; actual read failures retain their existing Problem behavior.

### Upgrading

Hosts that relied on the `conversation-read` Problem for a throwing subscriber no longer receive it after a successful read. The subscriber error appears in the console instead, without a new Problem id or Retry action. Fix the named subscriber rather than retrying or resending an accepted message.
