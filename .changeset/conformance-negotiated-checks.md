---
"@appsolutely-io/waypoint": minor
---

`waypoint-conformance` now checks a host as a negotiated client: every request after negotiation, the form-fill and plan suites' included, carries the negotiated protocol and agreement, with unbound protocol 1.0 traffic kept as the separate `unbound 1.0 compatibility` scenario, and it checks that a malformed agreement id is refused with 400 and that the conversation stream and the replies route are bound to the agreement. Every request is bounded (`requestTimeoutMs`, default 10 s, or the CLI's new `--request-timeout <ms>`) and so is the whole run (`runTimeoutMs`, default 5 min), so an unresponsive host fails with `request time limit` or `run time limit` instead of hanging.

### Upgrading

- `HttpRequest` gains an optional third argument, `HttpRequestOptions`, whose `signal` aborts when the runner gives up on the request; pass it to `fetch` so an abandoned request is cancelled.
- A host that passed before can now fail: bound requests under the negotiated protocol must work, and when it issues agreements it must refuse a malformed id with 400 and an unknown one with 409 `agreement-expired` on reads, sends, the stream and replies, and answer each request within the limit.
