---
"@appsolutely-io/waypoint": patch
---

With `renderWithWaypoint`, `rerender(element)` always keeps the supplied client and skin, and keeps component state only while the element retains its type, key and position in the tree, including with React Testing Library's StrictMode configuration. The helper's signature and return type are unchanged.
