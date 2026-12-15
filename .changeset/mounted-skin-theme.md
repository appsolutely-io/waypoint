---
"@appsolutely-io/waypoint": patch
---

Keep a mounted chat on the page when its skin changes between the default controls and antd. Adding or removing a provider's `useThemeTokens` hook no longer changes the order of its own React hooks. The same client keeps its conversation, received text, running reply and composer draft without repeating reads or sends. A fixed skin retains its existing theme precedence, live host theme updates and server hydration behavior, including when the host supplies a fresh inline theme hook on each render.

Changing skins can mount the controls again, resetting focus, scroll position, open panels, files chosen but not sent and an open form popup's unsent Message and Reference links. The conversation, running reply and composer draft text stay; popup input and file selections are not stored in that draft. A send failure already shown stays readable without another live alert when the skin changes; a new failure still announces once.

### Upgrading

No change is required for default/antd skin switching or adding and removing `useThemeTokens`. When replacing one theme hook implementation with another, give `WaypointProvider` a new `key`; a new inline function alone does not request a remount.
