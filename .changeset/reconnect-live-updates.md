---
"@appsolutely-io/waypoint": minor
---

When live updates stop because you need to sign in or the site cannot renew the connection, the chat now offers **Retry** even if a successful send cleared the warning. Once signed in, press Retry to reconnect without resending messages.

Hosts can call `client.refresh()` and subscribe to snapshot changes to watch `streamUnavailable`, which now also covers sign-in and failed renewal after a working subscription. A successful conversation load after a stream sign-in failure starts a new connection check. If you supply `problemText`, provide your own reconnect action while a conversation problem is visible. Custom translations can use `chat.liveUpdatesStopped` for the notice.
