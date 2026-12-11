---
"@appsolutely-io/waypoint": patch
---

While the Markdown renderer is first loading, the outline filter now matches at once the text that needs no renderer (messages not loaded yet, and a host's own text); only the loaded messages wait for it. While a failed load is retried, the filter searches the messages' source text, which is what the transcript shows then.
