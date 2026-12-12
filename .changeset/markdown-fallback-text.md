---
"@appsolutely-io/waypoint": minor
---

When the stock Markdown renderer's chunk cannot load or the renderer throws, a message in the chat now shows its stored text as written, as plain text (no HTML or Markdown is interpreted), beside the transcript's one Retry, instead of showing nothing. The loading line shows only before the first failure: after it, every body with text, including one that appears or changes later and one whose load is pending after a Retry, shows its stored text until rendering succeeds, and the rendered Markdown then replaces it once. This withdraws the earlier note that a failed message never shows its source: the temporary fallback shows the stored text as written, including HTML comments and link reference definitions, which the rendered message still hides; before the first failure, a loading message still shows only the loading line. A row is marked `data-body-unavailable`, and its bubble hidden, only when it has nothing to show: its text is whitespace only and it has no blocks or files; such a body shows the loading line while a load is pending. The fallback also carries the `.wp-markdown` class; to tell rendered Markdown from the fallback, use `.wp-markdown:not([data-markdown-fallback])`. A host Markdown renderer or a registered `markdown` widget is unaffected. The alert under the transcript, `chat.messagesUnavailable`, now reads "Some messages can't be formatted right now." (zh-Hans: "部分消息暂时无法排版显示。").

### Upgrading

Tests that expected a failed message body to be empty, its bubble hidden, or the alert's previous wording must expect the stored text in the bubble and the new wording instead.

A host style that must apply only to rendered Markdown must change `.wp-markdown` to `.wp-markdown:not([data-markdown-fallback])`; the plain-text failure fallback now also has `.wp-markdown`.
