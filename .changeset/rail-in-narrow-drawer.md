---
"@appsolutely-io/waypoint": minor
---

A host's `rail` replacement, from `slots.rail` or a provider's `parts.rail`, is now drawn in the narrow drawer too, instead of the built-in conversation list. The rail part is given `data.placement` (`"aside"` or `"drawer"`), and in the drawer an `onChoose` callback that closes it and returns focus to its toggle. With only a replacement and no conversation list, the narrow toggle now shows. When the chat widens with focus in a host's drawer list, focus moves to the same conversation's item in the wide rail, else to the rail's first control.

### Upgrading

- `PartData["rail"]` changes from `undefined` to `{ placement: "aside" | "drawer" }`; code typed against `undefined` must accept the object. This is source-breaking under the package's pre-1.0 version convention.
- A `slots.rail` or `parts.rail` replacement is now also drawn in the narrow drawer and is given `onChoose` there; call it after a choice, or the drawer stays open.
- With only a rail replacement and no conversations or conversation source, the narrow toggle now shows. A replacement that draws nothing for some users still gets the toggle and an empty drawer; draw a short empty state, or leave the replacement out for them.
