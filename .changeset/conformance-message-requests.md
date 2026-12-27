---
"@appsolutely-io/waypoint": patch
---

Send complete schema-defined messages and give every conformance run fresh request ids, sharing one run token across all suites. Replays resend the identical envelope. Persistent test stores grow with every run.

Replay checks require 2xx receipts with the same string message id and count user messages by content no other check uses; legacy hosts need not echo client message ids. Storage is polled for 5000 ms at 250 ms intervals by default (`clientIdDeadlineMs` and `clientIdPollMs` in `runConformance`). A verification read follows one poll interval after the first copy appears; unreadable results retry within the deadline. A second copy arriving after the verification read is not detected.

Plan refusal needs an actual 4xx step response, no successful outcome, no completed plan and no automatic Undo. Form policy refusals need 4xx and no stored result, child or message; 5xx means failure. Inspectable refusal effects are checked immediately and one poll interval later; both observations must be readable and preserve the checked state, with retries bounded by the original deadline. This includes forbidden form results/messages, agreement-bound messages, card answers, Stops of another version, confirmation rejections and refused plan steps. Known legitimate children entering the list late are allowed. Forbidden messages are found by content even without a client message id.

Unavailable stream openings are reported in `skipped`. The drop/refetch stream scenario checks opening only. The client-id stream part also reports a decoding/read error before its checked start as skipped, once, unless the runner closed it; authoritative reads still run. HTTP and stream base URLs accept trailing slashes.

Host test scripts must stream the given held-turn chunks verbatim: the text beginning with `Partial answer` now carries a run token. Client-id probe content beginning with `Client id check` also carries the token, so adapters must match its beginning, not its whole text. Other supplied scripted turn text, including `Authoritative after drop`, must also be preserved verbatim.
