---
"@appsolutely-io/waypoint": patch
---

Keep running reply announcements, queued announcement batches and pending form generation when controls mount again under the same provider and client, including skin, wrapper and child-key changes. Completed history stays silent, and each mounted chat keeps its own announcement attachment, so removing a sibling chat cannot silence it. A matching form answer remains available to the reopened popup, which restores its sending or generating status and announces completion once. Failed sends retain Retry and submitted material; Retry and Generate resend the same failed request once per press. Explicit popup closure or permanent removal still cancels its local fill; provider removal clears announcement timers and cancels pending popup work. A new client starts fresh. Popup input, selected files, open panels and scroll position retain their existing remount behavior.

### Upgrading

Keep the same `WaypointProvider` and client around controls that may mount again. For concurrent chats that can remount, pass each `WaypointChat` a stable, distinct `instanceKey`; do the same for concurrent `FormFillPopup` controls sharing a session. A chat or session that has never had overlapping keyless controls needs no new prop. After anonymous overlap, reducing the controls to one does not restore default transfer under the same provider/client; provide stable keys before the first overlap. Unmounting the provider ends its pending work; closing a form popup discards its pending local answer even if the server finishes generation.
