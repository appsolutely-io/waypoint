---
"@appsolutely-io/waypoint": patch
---

Show accepted edits, version selections, recoveries, messages and replies after leaving and returning to their conversation, even when an earlier read contained old text.
Keep current form requests, field edits, instruction drafts and newer problems when those late answers arrive.
Continue history loading from the adopted conversation when another read replaces its history.
Keep superseded refresh results associated with their original conversation, and ignore reads for a different conversation.
Avoid publishing unwritten draft edits during background refreshes.
Preserve unsaved restored text when another tab changes the draft, including a discard made while the return is still reading storage.
Recognize restored text already committed to storage even when its write acknowledgement was lost, so discarding its source does not create an extra copy.
Preserve a discarded source's removal after its text is sent, without consuming text restored again after Send or removing an item the person never discarded.
Keep withdrawal and dismissal durable after an earlier write failure, while preventing a failed call from removing its message during an unrelated later save.
Report an ordinary save's own storage failure independently of an earlier background failure.
