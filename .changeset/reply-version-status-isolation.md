---
"@appsolutely-io/waypoint": patch
---

Keep reply status and frozen text associated with the version and display that supplied them. Agreement replacement and exhausted stream recovery no longer restore an earlier version's read status onto a newer reply. A terminal read of an older version no longer leaves the known newer live reply stuck stopped. An end following an ignored older start cannot finish the newer reply, and that ignored start is consumed by only one end.

A Stop pressed while viewing history keeps separate frozen text for the live reply and the exact historical display. Returning live no longer shows historical text as the live reply. Stop still targets the live attempt, preserves the existing acceptance and uncertainty behavior, and is never automatically resent.

No public types, options, protocol fields, or message keys change. Hosts and custom transports need no code changes; update the package to receive these fixes. An omitted status in an authoritative replacement read retains its existing meaning, and same-version terminal precedence remains unchanged. A target version's own completed, failed, unavailable or stopped mark still wins over a later raw writing read. Completed, failed and unavailable do not themselves clear the associated Stop-refusal Problem; matching stopped evidence does, while the ordinary Problem lifetime remains unchanged.
