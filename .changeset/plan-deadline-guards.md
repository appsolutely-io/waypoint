---
"@appsolutely-io/waypoint": minor
---

Keep a bounded history of expired confirmations across backwards clock steps, plan switches and temporarily absent records, with independent entries for each plan and confirmation issuance. Recover rate-limit waits and notifications autonomously using the injected client clock, and clear wait timers when an intent resolves. Expose the optional `confirmationExpired` plan-view input and id-only `getIntentRetryAt` client observer, and document Unix epoch milliseconds for injected clocks.
