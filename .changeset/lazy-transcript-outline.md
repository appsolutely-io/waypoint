---
"@appsolutely-io/waypoint": patch
---

Load the transcript outline's filter, count, list and search index only when opened. Keep the disclosure available immediately and preserve its keyboard position while loading. Failed loads and renders expose the shared Retry without replacing the transcript or composer.

### Upgrading

Deploy the generated `dist/transcript-outline-*.js` chunk alongside the package's other build outputs. Package entry points and outline props remain unchanged.
