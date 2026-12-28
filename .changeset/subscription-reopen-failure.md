---
"@appsolutely-io/waypoint": patch
---

Keep bounded stream recovery running when a subscription throws synchronously during reopen. Exhausted attempts show the ordinary unavailable state and Retry instead of staying reconnecting without another attempt.
