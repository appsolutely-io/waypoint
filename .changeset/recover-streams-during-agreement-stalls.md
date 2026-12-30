---
"@appsolutely-io/waypoint": patch
---

After a failed agreement renewal, chat updates could stop silently when the connection dropped. The client now keeps trying to reconnect and shows a stream-unavailable notice if it runs out of retries.
