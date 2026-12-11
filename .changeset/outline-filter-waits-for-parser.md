---
"@appsolutely-io/waypoint": patch
---

The outline filter no longer lists a message for text the stock Markdown renderer does not show (a link's destination, an HTML comment) while the renderer is still loading. It says "Searching…" until the renderer has loaded, then lists the matches.
