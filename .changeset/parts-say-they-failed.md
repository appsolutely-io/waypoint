---
"@appsolutely-io/waypoint": patch
---

Say when a part of the chat could not be loaded, with a Retry that asks for it again. Message actions, cards, the file picker and the controls of a reply being written stayed missing without a word until the page was reloaded. The file picker and the reply controls say it where they belong. Actions and cards say it once for the conversation, in the notice after its messages; a card keeps its fallback text. A card rendered outside a chat says it in its place. The text, the draft and Send stay usable. When a Retry brings the file picker, its button takes the focus; when it brings the reply controls, the group around them does, so a second press of Enter does not stop the reply.

### Upgrading

A host that passes its own `format` must word `chat.partUnavailable`, `chat.filePickerUnavailable`, `chat.replyControlsUnavailable` and `chat.reloadPage`. The file picker says "The file picker could not be loaded." ("无法加载文件选择器。"), and the reply controls say "Stop and the other reply controls could not be loaded." ("无法加载“停止”等回复控件。"), so adjacent Retry buttons identify what each brings back. These words load with the chat, independently of the missing parts. Unknown keys follow the host formatter's existing missing-key behaviour.
