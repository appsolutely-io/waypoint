---
"@appsolutely-io/waypoint": patch
---

Report application callback failures through guarded `console.error` without changing delivery, cleanup or caller rejection behavior. The fixed diagnostic names the callback and passes its original thrown value separately. Snapshot subscriber errors during a following conversation read retain the documented `conversation-read` Problem.

### Upgrading

Expect console diagnostics for callback failures that were previously silent. Fix the named application callback; runtimes without `console` or `console.error` remain supported. Existing callback errors that reject an awaited client call still reject with the original value; logging does not make those calls succeed.
