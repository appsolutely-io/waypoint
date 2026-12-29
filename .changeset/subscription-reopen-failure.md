---
"@appsolutely-io/waypoint": patch
---

Keep one bounded stream recovery running when a probe rejects or a subscription throws, including after a synchronous status notification. Exhausted attempts show Retry, and a failed Retry leaves the stream available for another attempt.
