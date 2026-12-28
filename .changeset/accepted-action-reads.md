---
"@appsolutely-io/waypoint": patch
---

Refresh the currently shown conversation when the host accepts an edit, version selection, recovery, message or reply after the user left and returned, including a conversation that turned to form-fill. Earlier conversation reads cannot overwrite that refresh; current form requests, field edits and instruction drafts are preserved. Another conversation and disposal suppress it; problems, callbacks and plan execution retain their original visit ownership. Failure of a read caused by a prior visit's action keeps a currently shown problem, while a read without one and current-visit reads still report their failures. Prior-visit actions start the read without waiting for it; current-visit actions still await their read. Background reads persist host-message changes without publishing the current visit's unwritten draft edits, so accepted restored text does not reappear in another tab's draft.
