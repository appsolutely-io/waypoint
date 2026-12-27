---
"@appsolutely-io/waypoint": patch
---

Contain and report snapshot subscriber exceptions while the client processes stream events and their continuations, so state processing completes and later frames still arrive. Frames the client cannot process retain the normal stream failure and recovery handling; directly requested reply and storage changes retain their caller exception policies.

An adapter delivering `open` synchronously during subscription now keeps its subscription when a snapshot subscriber throws, without a second `transport.subscribe` diagnostic; the adapter's own failures are still reported.
