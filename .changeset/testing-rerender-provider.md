---
"@appsolutely-io/waypoint": patch
---

Keep the client and skin supplied to `renderWithWaypoint` when the returned view calls `rerender(element)`. Rerendering changed props preserves component state, including when React Testing Library enables StrictMode. The helper's signature and return type are unchanged.
