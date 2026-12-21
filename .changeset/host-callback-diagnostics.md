---
"@appsolutely-io/waypoint": patch
---

Report application callback failures through guarded `console.error` without changing delivery, cleanup or caller rejection behavior. The fixed diagnostic names the callback and passes its original thrown value separately. When a callback propagates another callback's failure, each failed invocation is reported, even when the thrown value is shared. Rejection observation retains the adapter's original Promise so diagnostics do not postpone client completion behind the host's other reactions.

### Upgrading

Expect console diagnostics for callback failures that were previously silent. Fix the named application callback; runtimes without `console` or `console.error` remain supported. Existing callback errors that reject an awaited client call still reject with the original value; logging does not make those calls succeed.
