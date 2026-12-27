---
"@appsolutely-io/waypoint": patch
---

Contain and report subscriber exceptions during stream processing, automatic startup and hydration, online recovery, timers, queued frame replay, independent persistence, unattended agreement renewal and outbox delivery, intent prefetch, Stop submission and factual readback, so remaining subscribers and later frames continue normally. Direct calls retain their existing exception policies after connection work finishes; a direct refresh joining a newer failed stream read receives its unavailable result, while genuine frame processing failures retain normal stream recovery.
