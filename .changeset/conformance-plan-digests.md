---
"@appsolutely-io/waypoint": patch
---

A host that previously passed plan conformance can now fail if a readable final immediate plan in `running`, `undoing`, `completed`, `submitted`, `undone` or `needs-attention` changes or omits the confirmed digest or, for Undo, the first runnable digest. The suite reports `<scenario>: <plan id> digest missing` or `<scenario>: <plan id> digest changed` on the first such read for each plan, even if a later read is correct. Return the confirmed digest with every execution and result read, and ask for a new confirmation before the content changes; `docs/plan-protocol.md` has the rule.
