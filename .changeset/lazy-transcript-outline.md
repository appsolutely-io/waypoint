---
"@appsolutely-io/waypoint": patch
---

Load the transcript outline's filter, count, list and search index only when opened. Keep the disclosure available immediately and preserve its keyboard position while loading. Show the shared loading text until the outline code arrives. Failed loads and renders expose the shared Retry without replacing the transcript or composer. The opened outline uses its natural content height, with only the existing list scroller; pending and failed loads reserve no empty area.

### Upgrading

Deploy the generated `dist/transcript-outline-*.js` chunk alongside the package's other build outputs. Package entry points and outline props remain unchanged.
