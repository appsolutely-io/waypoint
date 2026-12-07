---
"@appsolutely-io/waypoint": minor
---

Keep expired confirmations unavailable across backwards clock steps and temporarily absent records, and recover rate-limit waits from the first finite clock reading. Expose the optional `confirmationExpired` plan-view input and `getIntentRetryAt` client observer, and document Unix epoch milliseconds for injected clocks.
