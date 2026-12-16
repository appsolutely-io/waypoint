---
"@appsolutely-io/waypoint": patch
---

Keep reply state consistent with what the client can send and what the transport confirmed. Stop is unavailable after disposal and in form-fill conversations. Legacy hosts retain the local 15-second request minimum for the current user turn and conversation visit, while matching host-owned deadlines remain authoritative. Explicit agreement Retry clears only the agreement problem resolved by its adopted successful read without an extra request. Snapshot subscriber exceptions preserve accepted delivery and still surface to the host, instead of making a delivered message uncertain or retryable.

No public types, options or message keys change. Hosts should handle snapshot callback errors separately from delivery failures and must not resend an accepted message because its snapshot callback threw.
