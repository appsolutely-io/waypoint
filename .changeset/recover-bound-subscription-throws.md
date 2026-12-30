---
"@appsolutely-io/waypoint": patch
---

Recover a bound subscription that throws before its first callback. Startup reads within its usual budget, a switch starts reading the destination before rejecting with the original thrown value, and stream Retry settles with its read result if the client stays active during subscription installation. A published load starts recovery. A throw while reopening after a successful probe uses the next delay. Recovery keeps the last loaded reply, ignores the abandoned listener and never resends. A due probe can supersede an ordinary read or a page in progress. Adapters can throw before the first callback or report failure through the callback and must clean up if no handle returns. If a subscription throws during agreement renewal, the client reports the automatic read failure and schedules no further stream probe for that renewal. An ordinary refresh can still load the conversation.
