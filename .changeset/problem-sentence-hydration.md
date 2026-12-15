---
"@appsolutely-io/waypoint": patch
---

Keep a server-rendered chat's generic problem sentence during hydration even when another chat has already loaded the specific sentences. The provider's formatter and problem details now follow the same fixed server snapshot as the other lazy parts, then show the loaded sentences after hydration commits. Both shipped languages and the neutral and Ant Design skins follow this behavior. Client-only chats still use loaded sentences immediately, and Refresh remains available before the sentences load.

The same snapshot applies when a host passes the package formatter directly or delegates to it, including cached sentences. A host's own deterministic translations remain available before the lazy sentences load. Loading those sentences does not render ordinary message rows again.

Hosts need no API or configuration migration. Server-rendered problem details and specific sentences wait for hydration even when the server process has already loaded them; update first-paint assertions that expected the warm process's sentences or details.
