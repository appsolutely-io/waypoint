---
"@appsolutely-io/waypoint": patch
---

Load the transcript outline's filter, count, list and search index only when opened. Keep the disclosure available immediately and preserve its keyboard position while loading. Keep the polite loading status inside the collapsible content only while the first download is pending. Opening commits the empty region before a local zero-delay timer supplies its only loading text; closing and unmounting clear the timer. The closed outline hides the region with its content, and reopening while pending starts empty again. Success, failure and cached code leave no outline loading status. Retry uses the failure part's separate status. Failed loads and renders expose the shared Retry without replacing the transcript or composer. The opened outline uses its natural content height, with only the existing list scroller; pending and failed loads reserve no empty area.

### Upgrading

Deploy the generated `dist/transcript-outline-*.js` chunk alongside the package's other build outputs. The first time the outline opens after a page load, its filter and links are not yet in the document when the click returns, so a host test that opens the outline must wait for the filter (for example with `findByRole("searchbox")`) before querying it or its links. Package entry points and outline props remain unchanged.
