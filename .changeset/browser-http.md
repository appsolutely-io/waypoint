---
"@appsolutely-io/waypoint": minor
---

Add `createBrowserHttp` to `/browser` for same-origin cookie requests and SSE. Only 200 event-stream responses open. Authentication and sign-in redirect refusals allow one silent recovery after a successful request started after the stream attempt was sent, including success before its refusal, reporting reconnecting/open only on acceptance. Transient failures, including 408, use bounded jittered backoff with 429/503 Retry-After as a minimum. Countdown timers tolerate clock rollback; online/visible hints wake plain waits or expired server waits. HTTP object refusals inherit missing retryAfter in seconds. Requested-path classification and cancellation remain explicit.
