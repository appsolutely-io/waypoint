---
"@appsolutely-io/waypoint": patch
---

`client.regenerate(id)` now refuses what it cannot regenerate the way `client.editMessage` and `client.selectVersion` already do: a missing message, a user message, a notice, or a reply the client has no way to ask for again (no `versions` port and no reply failure that allows a regenerate, a reply failure whose recovery is `none`, or a reply whose reply failure is no longer the active one, for example after a newer version of it started) reports `refused` / `message-version` and calls no port, where it used to return without a word. `client.canRegenerate(id)` is false for the same messages. A disposed client still does nothing, and the reply row's Retry is unchanged.

`client.regenerate` on a user message no longer resends it, even when the conversation's reply failure asks for that message to be resent. A host that wants that resend calls `client.retryReply()`, which still sends it.

This is a patch: `docs/message-versions.md` already says regenerate applies to assistant messages only and refuses what does not fit with `refused` / `message-version`; the client now does what it documents.
