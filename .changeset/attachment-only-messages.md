---
"@appsolutely-io/waypoint": minor
---

Send a message that carries files and no text. `client.send(files)` with an empty or whitespace-only draft queues the message when the host negotiated the new capability `attachment-only-messages` and every one of its 1–20 files is well formed and one the upload port takes; the text is sent as typed, usually `content: ""`, with the stored file references. Otherwise such a send resolves `false` and, when files were given, reports `refused` with the id `attachments`, before contributions and `beforeSend` run, so nothing is queued or uploaded. A message with text behaves as before. The protocol schema allows empty `ReplyMessage.content` only together with at least one attachment.

### Upgrading

- `attachments` is a new client-reserved problem id: hosts must not use it as a problem id.
- Hosts opt in by negotiating the new capability `attachment-only-messages`; a host that does not return it keeps receiving only messages with text, so it needs no change. A host that returns it must accept empty `content` on a message that carries attachments and return those attachments in its reads. The client offers the capability only when it has an upload port.
- A `beforeSend` middleware that removes all text from a message is now refused (`send` resolves `false`, problem `refused`) unless the message carries files the host takes and the host negotiated the capability; before, such a message was sent with empty `content`.
- `createScriptedTransport`'s `negotiated` profile now answers `attachment-only-messages` and returns message attachments in reads; a test that pins its capability list adds the new entry.
- The conformance runner checks hosts that negotiate the capability (with `client-message-ids`) when the new `ConformanceConfig.attachmentReference` hook supplies a stored file reference, and skips the check otherwise; the CLI has no such hook and always skips it.
