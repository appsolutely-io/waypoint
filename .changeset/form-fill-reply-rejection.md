---
"@appsolutely-io/waypoint": patch
---

Form fill: a send whose `reply` rejects is now handled like one the host did not accept. The failure alert shows, Retry is offered and resends the same request, and if the conversation was left or the client was swapped meanwhile the request is ended so Generate can be used again. Before, the request stayed pending with no Retry and Generate disabled. The popup's status now says "Sending" while the request is being sent, then "Generating draft…" once the host accepted it. If the conversation is left or the client is swapped before the reply settles, the status is cleared instead, and a reply accepted after a client swap ends its request like one accepted after leaving the conversation.
