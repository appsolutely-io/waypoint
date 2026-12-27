---
"@appsolutely-io/waypoint": minor
---

Add `createBrowserHttp` to `/browser` for same-origin cookie HTTP requests and SSE streams. Only 200 event-stream responses open. A subscription stopped by 401/403 can resume once after a successful request that began after the refusal; other permanent refusals require an explicit reopen. Transient failures use bounded jittered backoff, with valid 429/503 `Retry-After` values as a minimum wait. Online/visible hints shorten only plain backoff. Object HTTP refusals inherit a missing `retryAfter` from that header in seconds. Conversation reads and stream paths remain distinct. Redirects are refused and unsubscribing cancels fetch, reading, timers and recovery listeners.
