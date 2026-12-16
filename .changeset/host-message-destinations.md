---
"@appsolutely-io/waypoint": minor
---

Add `WaypointChatHandle.navigateToMessage` through the React 19 ref prop, with persistent JSON `MessageDestination` objects, body loading, windowed article reveal, cancellation and bounded waits. Pause following new messages on admission, preserve reader input and newer navigation, and provide localized navigation status. Deliberate actions may request article focus; restoration preserves focus. Retain focused controls across message-body replacements and guard removal handoffs against newer reader actions.

Factory clients expose a stable, readonly, standard `AbortSignal` that aborts synchronously on disposal. Custom clients without the optional signal continue to render and return `unavailable` for host navigation.

### Upgrading

Pass a `ref` to `WaypointChat` and import `WaypointChatHandle`, `MessageDestination`, `MessageNavigationOptions`, `MessageNavigationResult` and `MessageNavigationCode` from the React entry as needed. Store destinations within the authenticated account/server namespace and preserve IDs exactly. Mount the intended conversation before navigating; the host retains ownership of routing and history. Obtain the current handle again after remount, client replacement or conversation-visit change. Custom client implementations that support navigation must supply the standard lifetime signal and abort it synchronously on disposal. No migration is required for existing callers.
