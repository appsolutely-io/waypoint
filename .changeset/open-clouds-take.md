---
"@appsolutely-io/waypoint": minor
---

Add `assistantAnnouncements` to choose stock or host ownership of assistant outcome announcements, and `pendingStatusText` to customize each pending row's non-live status sentence. Expose optional `PartPending.attachmentsUnavailable` and the stock `describedBy` string to custom failed-send controls.

### Upgrading

Existing callers retain stock announcement ownership and the current pending sentences. Configure `assistantAnnouncements` and `pendingStatusText` on `WaypointProvider`, or on a `WaypointChat` with its own `client`. A chat without its own `client` inherits only the provider's settings and ignores these props on the chat, including when both specify a value. Set `assistantAnnouncements="host"` only when the host announces assistant arrivals, completions, failures, batches and repeated outcomes from its own business state in its own polite live region(s), including when retaining the stock reply row. The library supplies no assistant sentence in this mode; existing `format`/`t` keys remain available for hosts that want stock wording. Visible failures and recovery actions remain available. Changing ownership applies to the next delivery without replaying already marked outcomes.

Draft-left-behind notices remain stock-owned, and waiting, writing, stopping, overdue and host-busy progress retain their feedback. When a draft notice and an assistant outcome coincide, stock announces only the notice and the host announces the outcome in a separate polite region; assistive technology may queue or drop either. The stock announcement region explicitly sets `aria-relevant="additions text"` as defined by [WAI-ARIA 1.2](https://www.w3.org/TR/wai-aria-1.2/#aria-relevant). This does not guarantee that clearing one region cannot compete with another; screen-reader audio has not been verified.

Consumers that inspect exact failed-send part-data keys must accept `{ pending, describedBy }`. Set `aria-describedby={data.describedBy}` on custom buttons to reuse the exact string stock buttons use. This is independent of `PartProps.describedBy` for composer hints. Both pending bubble and control summaries include `attachmentsUnavailable` only when the client sets it.

`pendingStatusText(pending)` applies to sending, uploading, failed and sent rows, including attachment-loss failures. A non-whitespace string changes only the sentence, preserving its supplied whitespace. `undefined`, an empty string or whitespace-only text uses the existing per-status `format` sentence. The status node and id, files line, problem text, Details, existing live behaviour and stock button-description predicates remain unchanged. The callback does not omit the paragraph or transfer ownership of pending failure announcements to the host.
