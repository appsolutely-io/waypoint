---
"@appsolutely-io/waypoint": patch
---

Keep reply state consistent with what the client can send and what the transport confirmed. Stop is unavailable after disposal and in form-fill conversations. Legacy hosts retain the newest accepted request's local 15-second minimum by dispatch order for user messages absent at that dispatch, bounded by the conversation visit, while matching host-owned deadlines remain authoritative. Explicit agreement Retry clears only the agreement problem resolved by its adopted successful read without an extra request. Snapshot subscriber exceptions during a delivery publication preserve acceptance and propagate to the host. A subscriber exception during the following read instead reports `unavailable` with id `conversation-read`; delivery stays accepted and reload does not resend the message.

Subscriber exceptions no longer block later queued writes or retain sending, loading and retry ownership. Direct message preparation failures restore the prior reply state and steps, preserving the original error even if cleanup throws; accepted messages remain accepted. A failure while publishing an outbox claim sends nothing and releases the unsent attempt for an explicit retry, with and without client message ids.

No public types, options or message keys change. Hosts should handle snapshot callback errors separately from delivery failures and must not resend an accepted message because its snapshot callback threw.
