---
"@appsolutely-io/waypoint": patch
---

A translation key that is really missing no longer leaves an empty label in the web chat: it shows the key itself and, in development, logs one console warning, while a key whose catalogue is still loading stays quiet until it arrives. The standalone formatter (`/messages`) now does the same instead of throwing in development.
