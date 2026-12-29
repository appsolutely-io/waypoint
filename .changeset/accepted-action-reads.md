---
"@appsolutely-io/waypoint": patch
---

Show accepted edits, version selections, recoveries, messages and replies after leaving and returning to their conversation, even when an earlier read contained old text.
Keep current form requests, field edits, instruction drafts and newer problems when those late answers arrive.
Continue history loading from the adopted conversation when another read replaces its history.
Keep superseded refresh results associated with their original conversation, and ignore reads for a different conversation.
Avoid publishing unwritten draft edits during background refreshes.
Keep withdrawal and dismissal durable after an earlier write failure, while preventing a failed call from removing its message during an unrelated later save.
Report an ordinary save's own storage failure independently of an earlier background failure.
Use a new request id when deliberately repeating a settled version action after an accepted regenerate, including acceptance after leaving the conversation.
Allow a fresh regenerate after an accepted request without a failure episode or a definitive refusal, including after leaving, without letting an older completion retire a newer request's id.
