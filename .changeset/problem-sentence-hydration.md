---
"@appsolutely-io/waypoint": patch
---

When a chat uses the provider's default formatter, keep its server-rendered generic problem sentence during hydration even when another chat has already loaded the specific sentences. Its formatter and problem details follow the same fixed server snapshot as the other lazy parts, then show the loaded sentences after hydration commits. Both shipped languages and the neutral and Ant Design skins follow this behavior. Client-only chats still use loaded sentences immediately, and Refresh remains available before the sentences load. Loading those sentences does not render ordinary message rows again.

A host-supplied `format` is used unchanged, including a package formatter passed directly or through a delegate. The provider does not make the package formatter return temporary empty strings to host code during server rendering or hydration. Host-owned translations and caches retain their existing behavior. This fix does not prevent hydration mismatches when a host formatter's own output changes between server and client rendering, including a delegate whose package catalogue loads between those renders.

Hosts need no API or configuration migration. With the provider's default formatter, server-rendered problem details and specific sentences wait for hydration even when the server process has already loaded them; update first-paint assertions that expected the warm process's sentences or details.
