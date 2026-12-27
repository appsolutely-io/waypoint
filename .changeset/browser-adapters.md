---
"@appsolutely-io/waypoint": minor
---

Add an optional `/browser` entry with `createBrowserPlatform`. Applications can supply browser clock, connectivity, visibility and random v4 UUIDs without writing the platform adapter themselves. Importing or constructing the adapter is safe during server rendering. Existing entry points and injected ports are unchanged.
