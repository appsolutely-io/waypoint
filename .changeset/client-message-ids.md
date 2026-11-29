---
"@appsolutely-io/waypoint": minor
---

The protocol gains the capability `client-message-ids`, which the client always offers. A host that answers with it stores every message the client sends with its `clientMessageId`, returns that id on the message in every read that holds its body, and carries it on every `message.start` it streams for that message, through the new optional `FrameMessageStart.clientMessageId`. `waypoint-conformance` checks the read half when a host answers with it (scenario `client message ids`): it posts a message no other check posts and reads the conversation until its stored copy appears, failing when the copy lacks the sent id or does not appear within the bound. Given the new optional `ConformanceConfig.stream`, which the CLI always gives, the check also opens the conversation stream before the post and fails when a user `message.start` streamed for the stored copy lacks the sent id; a host that streams no user starts, or whose stream cannot be opened as SSE, is checked on its reads only. `ConformanceConfig` gains the optional `clientIdDeadlineMs` and `clientIdPollMs` (defaults 5000 and 250 ms), for a host that stores sent messages more slowly; the bound counts from the post's response, and the `waypoint-conformance` CLI always uses the defaults. Values that are not finite numbers above zero, or a poll above the deadline, fail the run before any request.

### Upgrading

- `Capability` and `CAPABILITIES` gain `"client-message-ids"`; an exhaustive `switch` over `Capability` or a `Record<Capability, …>` must add it.
- `FrameMessageStart` gains the optional `clientMessageId`; code that builds or checks every field of a start must allow it.
- A host that negotiates capabilities from the client's offer now sees `client-message-ids` in it; answer with it only when the host meets its rules, as `docs/reply-protocol.md` ("Client message ids") states.
