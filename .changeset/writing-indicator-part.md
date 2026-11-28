---
"@appsolutely-io/waypoint": minor
---

Add a `writingIndicator` part: the marker in a reply's bubble while it is being written. A host can replace or remove the marker alone, without replacing the bubble or rendering the message's markdown itself. The part is given `{ phase, overdue, label? }`; `phase` is `"writing"` for a reply being written, and `overdue` follows the reply row. A slot that returns `null` removes the marker and leaves no space; the reply row still says the reply is being written to assistive technology, so a replacement that draws text should be `aria-hidden`, as the default marker is. The default look does not change.

### Upgrading

- `PartName` and `partNames` gain `"writingIndicator"`; an exhaustive `switch` over `PartName` or a `Record<PartName, …>` must add it. This is source-breaking under the package's pre-1.0 version convention.
- The `[data-writing]` marker is no longer a direct child of the bubble; it sits in `<div data-part="writingIndicator">`. A selector such as `[data-part="bubble"] > [data-writing]` must become `[data-part="bubble"] [data-writing]`.
