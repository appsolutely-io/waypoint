---
"@appsolutely-io/waypoint": patch
---

Report application callback failures through guarded `console.error` without changing delivery, cleanup or caller rejection behavior. The fixed diagnostic names the callback and passes its original thrown value separately. When a callback propagates another callback's failure, each failed invocation is reported, even when the thrown value is shared. Rejection observation retains the adapter's original Promise so diagnostics do not postpone client completion behind the host's other reactions. Only a native `Promise` is observed: a rejecting thenable of another kind is not reported. An invocation the core itself cancelled (its signal already aborted) is not a host failure and is not reported.

### Upgrading

Expect console diagnostics for callback failures that were previously silent. Fix the named application callback; runtimes without `console` or `console.error` remain supported. Existing callback errors that reject an awaited client call still reject with the original value; logging does not make those calls succeed. For every callback the core wraps, not only subscribers and observers, a rejection of the Promise it returns is now observed and so counts as handled: a host that returns a rejecting Promise and never awaits it no longer raises an unhandled-rejection event, and sees the diagnostic in the console instead.
