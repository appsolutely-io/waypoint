---
"@appsolutely-io/waypoint": patch
---

Say when a part of the chat could not be loaded, with a Retry that asks for it again. Message actions, cards, the file picker and the controls of a reply being written stayed missing without a word until the page was reloaded. The file picker and the reply controls say it where they belong. Actions and cards say it once for the conversation, in the notice after its messages; a card keeps its fallback text. A card rendered outside a chat says it in its place. The text, the draft and Send stay usable. When a Retry brings the file picker, its button takes the focus; when it brings the reply controls, the group around them does, so a second press of Enter does not stop the reply.

### Upgrading

A host that passes its own `format` words one more key: `chat.partUnavailable`.
