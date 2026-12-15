---
"@appsolutely-io/waypoint": patch
---

Keep the initial server rendering of stock lazy parts independent of modules already loaded in the process. A warm server render now omits Copy from message actions and Attach files and its file input from the composer, which still includes Send. A choice card shows "Loading message…" instead of its choices and Submit. A writing reply keeps "Writing" but omits Stop. A stock Markdown message shows "Loading message…" instead of its message text. These parts follow the current download state after hydration.

### Upgrading

Hydrated hosts need no API or configuration migration. If your host relies on these contents in the first server paint, allow the loading text or omitted controls and check the completed content after hydration. Preloading the stock modules in the server process no longer includes their content in the initial server HTML; the stock Markdown message text also waits for hydration. Update first-paint assertions that depended on the warm server output.
