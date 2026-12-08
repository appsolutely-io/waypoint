---
"@appsolutely-io/waypoint": patch
---

The stock composer sends picked files without text when the host negotiated `attachment-only-messages`: Send and the send key accept files alone there, as `send(attachments)` already did. The needs-text reason now shows only once a host has answered without the capability, with new wording ("This site needs text with files." / "本站要求附件消息带有文字。"); hosts that override `composer.needsText` keep their text. Picked files count only in the conversation they were picked in and never in a form-fill conversation.

Client fixes: text typed while a message without text is being checked stays in the draft instead of going out with the files. A second `send` while such a message is being checked resolves `false`, because the send gate is busy, as during any send in flight. The send gate is released when the conversation becomes unavailable because the stream held too many frames. A restored message without text that is edited into the draft during a send keeps its file requirement. No public type changes.
