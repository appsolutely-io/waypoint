---
"@appsolutely-io/waypoint": patch
---

Keep an explicitly newer conversation read's reply status, text and steps separate from a subscription attempt whose effective version is known, including when an agreement is replaced or recovery ends. Reconcile marks and covered stream fields on every read so lower and same-version reads keep their ordinary behaviour. Ignore explicitly older starts when the current effective version is known, and unassociated ends on non-writing replies while retaining their normal refresh and read-only writing behavior. Unnumbered starts over a writing reply restart it and, when its effective version is known, accept subsequent text for that version.

Upgrading: hosts that need version isolation should consistently number both `message.start.versionIndex` and read messages' `versionIndex`; see the paired example in `docs/reply-protocol.md`. Unnumbered attempts keep existing inference and can remain unknown; numbering a read alone does not protect it from an unknown attempt's cleared body. There are no new protocol fields or public methods. An end cannot mark a finished, read-only answer as failed; explicitly report `status: "writing"` when a read-only reply is still being written.
