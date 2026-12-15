---
"@appsolutely-io/waypoint": patch
---

Include English and Simplified Chinese problem sentences in the React main entry so a host formatter delegating to `createFormatter` renders the same specific sentence on the server and during hydration, even before another chat has loaded anything. Remove the separate problem download and its formatter scoping without changing the public API or host formatter identity.

Hosts need no configuration changes. Update first-paint assertions that expected a generic sentence or absent problem details: the specific sentence and details are now available immediately. The React entry remains subject to its existing 64 kB gzip budget.
