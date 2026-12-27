---
"@appsolutely-io/waypoint": minor
---

Add `createBrowserHttp` to `/browser` for same-origin cookie HTTP requests and SSE streams. Only 200 event-stream responses open; permanent refusals stop until the host explicitly reopens the conversation. Transient failures use bounded jittered backoff and 429/503 honour `Retry-After`. Object HTTP refusals inherit a missing `retryAfter` from that header in seconds. Conversation reads and stream paths remain distinct. Redirects are refused and unsubscribing cancels fetch, reading and retry timers.

The standalone chat server restricts Host and Origin, requires JSON POSTs, validates wire inputs and fixes a conversation's protocol after its first message. Named limits bound conversations, titles, messages, receipts and streams; stalled stream readers are disconnected without dropping stored messages. Shutdown cancels hanging reply callbacks and iterators without retaining per-piece abort listeners.
