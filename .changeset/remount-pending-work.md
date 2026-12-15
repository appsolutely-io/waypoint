---
"@appsolutely-io/waypoint": patch
---

Keep running reply announcements, queued announcement batches and pending form generation when controls mount again under the same provider and client, including skin, wrapper and child-key changes. Completed history stays silent, and a matching form answer remains available to the reopened popup. Explicit popup closure or permanent removal still cancels its local fill; provider removal clears announcement timers and cancels pending popup work. A new client starts fresh. Popup input, selected files, open panels and scroll position retain their existing remount behavior.

### Upgrading

No host changes are required. Keep the same `WaypointProvider` and client around controls that may mount again. Unmounting the provider ends its pending work; closing a form popup discards its pending local answer even if the server finishes generation.
