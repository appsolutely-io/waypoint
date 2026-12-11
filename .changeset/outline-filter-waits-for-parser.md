---
"@appsolutely-io/waypoint": patch
---

The outline filter no longer matches a message for text the stock Markdown renderer does not show (a link's destination, an HTML comment) while that renderer is still loading. During its first load only the loaded messages wait, and the filter says "Searching…"; messages not loaded yet, and a host's own text, match at once. After a failed load, and while it is retried, the transcript shows the messages' source text and the filter searches that.
