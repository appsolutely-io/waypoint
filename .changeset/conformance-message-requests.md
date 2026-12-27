---
"@appsolutely-io/waypoint": patch
---

Send complete schema-defined messages and give every conformance run fresh request ids, sharing one run token across all suites. Replays resend the identical envelope. Persistent test stores grow with every run.

Replay checks require 2xx receipts with the same string message id and count user messages by content no other check uses; legacy hosts need not echo client message ids. Storage is polled for 5000 ms at 250 ms intervals by default (`clientIdDeadlineMs` and `clientIdPollMs` in `runConformance`). A verification read follows one poll interval after the first copy appears; unreadable results retry within the deadline. A second copy arriving after the verification read is not detected.

Plan refusal needs an actual 4xx step response, no successful outcome, no completed plan and no automatic Undo. Form policy refusals need 4xx and no stored result, child or message; 5xx means failure. Wrong-subject child lists are read again after one poll interval. Forbidden messages are found by content even without a client message id.

Unavailable or non-SSE stream checks are reported in `skipped` as `drop then refetch stream` or `client message ids stream`; authoritative reads still run. HTTP and stream base URLs accept trailing slashes.
