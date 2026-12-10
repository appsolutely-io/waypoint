---
"@appsolutely-io/waypoint": patch
---

Form fill: a send whose `reply` rejects is now handled like one the host did not accept. The failure alert shows, Retry is offered and resends the same request, and if the conversation was left or the client was swapped meanwhile the request is ended so Generate can be used again. Before, the request stayed pending with no Retry and Generate disabled. The popup's status now says "Sending" from the press until the send ends, then "Generating draft…" once the host accepted the request.
