---
"@appsolutely-io/waypoint": minor
---

`WaypointChat` with no `client` prop and no `WaypointProvider` above it now throws `A client is required: pass the client prop or render inside WaypointProvider` instead of drawing the empty-conversation text, so a missing client is seen at once and no longer passes for an empty conversation. The headless hooks throw `A client is required`.

### Upgrading

- Pass `client`, or render `WaypointChat` inside a `WaypointProvider` that has one. A client created after mount, or only in the browser, means rendering the chat once it exists.
- A server render of `WaypointChat` without a client throws too; render it with the client the server has, or not at all.
