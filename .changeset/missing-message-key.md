---
"@appsolutely-io/waypoint": minor
---

The standalone formatter (`/messages`) no longer throws in development for a key its catalogue lacks: it shows the key itself and logs a one-time console warning instead, so a host test that expected the throw must check for the warning. The web chat now does the same for a key that is really missing, instead of leaving an empty label, while a key whose catalogue is still loading stays quiet until it arrives. The web chat reports each gap once per shipped catalogue (`en`, `zh-Hans`), whatever locale tag chose it; the standalone formatter reports it under the locale you pass.
