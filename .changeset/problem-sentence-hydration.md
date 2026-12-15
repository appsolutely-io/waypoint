---
"@appsolutely-io/waypoint": patch
---

Keep problem sentences and details consistent during server rendering and hydration across multiple chats, in both shipped languages and the neutral and Ant Design skins. The sentences are included in the React entry, so every formatter has them from the start, including a host formatter that delegates to the package's `createFormatter`.

Host-supplied formatters retain their identity, wording and cache behavior. Hosts need no API or configuration migration; first-paint assertions should expect the specific problem sentence and details on the server and client.
