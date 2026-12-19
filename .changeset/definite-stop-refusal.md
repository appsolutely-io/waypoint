---
"@appsolutely-io/waypoint": minor
---

A Stop the host definitely refuses no longer leaves the reply shown as stopped while the host goes on writing. A definite refusal is a rejection with `refused`, or with `agreement-expired` for the agreement the Stop was sent under. The client reports it at once under the reserved problem id `reply-stop-refused`, with the host's code and detail, keeps the reply as it was shown and reads the conversation again. The first read issued after the refusal, and after the last stream frame the stopped display hid, shows the host's reply as it is and offers Stop again while the host is still writing. When an agreement renewal cannot read after the refusal, the client reads once itself; while the binding is stalled the display stays until `client.refresh()`. A host `stopped` status for that reply clears the report. The client never sends the Stop again. Unknown outcomes keep the existing stopped display.

The chat words the refusal as “The reply you just asked to stop could not be stopped.” and offers Refresh, which reads the conversation. `problemView` and `problemAction` from `/hooks` give the same key and action to renderer-neutral hosts.

### Upgrading

- Adapters and proxies in front of the replies route must reject a Stop with `refused` or `agreement-expired` only when no attempt with that `clientReplyId` was accepted, counting every retry they made themselves. One that retried and cannot establish this must reject with `in-doubt` instead: the client takes a definite refusal as proof the Stop was never accepted.
- Every `problemText` must test `problem.id === "reply-stop-refused"` before any branch on `problem.code` or `problem.host`, and return its own Stop sentence for it. A `problemText` that branches on the code alone words this Stop as an ordinary refusal. The default Refresh action is not drawn when a `problemText` is provided, whatever it returns, so a host that wants one returns it as `action`.
- Hosts, `report` callers and platform id sources must not use `reply-stop-refused` as their own Problem id; it is now one of the client's reserved ids.
- The displayed reference and `WaypointEvent.problemId` of such a refusal are `reply-stop-refused`, shared by every such refusal, not the Stop's `clientReplyId`. Do not use them to correlate, deduplicate or retry the request; record the request id at `transport.send` if telemetry needs it.
- Headless UIs drawn from `/hooks` must follow the snapshot for the reply's status and `canStopReply()`, and must not latch a reply as stopped after a Stop was pressed: a refused Stop's reply returns to writing.
- Hosts supplying a complete custom message catalogue or formatter must add `chat.reply.stopRefused`. Its default English text is “The reply you just asked to stop could not be stopped.” The shipped Simplified Chinese text is “未能停止您刚才请求停止的回复。”
- Hosts that run conformance checks should add end-to-end checks of their own deployment: a Stop rejected with `refused` or `agreement-expired` was not accepted by any attempt, including retries behind adapters and proxies, and a repeated Stop with the same `clientReplyId` receives its first response.
