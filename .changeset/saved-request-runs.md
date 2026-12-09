---
"@appsolutely-io/waypoint": minor
---

Saved requests are checked before they run, and a Retry sends the same run. With a document loader, `runFlow` refuses a document of another request (`refused` / `flow-identity`, unless `FlowSource.isAlias` declares it an alias), a document that changed since the user reviewed it (`refused` / `flow-changed`, with `options.reviewed`), and values that do not bind to the document, before the host is called. Each logical run carries a run id from `platform.ids()`: the host receives it as `run(id, values, document, { runId })`, `client.flowRunId()` makes one, and `runFlow(id, values, { runId })` sends it again. A run superseded by a newer one resolves with nothing and leaves the newer run's document alone. The stock panel's Retry keeps its own copy of the values with the run id; when the document changed, it opens the request's drawer again with the kept values and a notice, and waits for Run, which starts a new run. A drawer whose client is replaced closes. A list refresh or failure while rows are shown says so, with the list's Retry above the rows. `schema.json` and `validateFlowDocument` now agree on one document contract.

### Upgrading

- A custom `WaypointClient` adds `flowRunId()`, accepts `runFlow(id, values, options?)` with `options.runId` and `options.reviewed`, and supplies the required `ClientSnapshot.flowsLoad` (`idle` before any load, `done` when the client has no `flowSource`). A hand-built snapshot supplies `flowsLoad` too.
- `useFlows()` returns `status`, the client's `flowsLoad`.
- `loadFlows()` superseded by a newer call now resolves with nothing instead of rejecting; only the latest call sets `flowsLoad`.
- `setFavourite` now resolves after a successful write even when the reload after it fails; `flowsLoad: "failed"` reports the reload.
- `FlowSource.run` receives a required fourth argument `{ runId }`, and its third is `document: Flow | undefined`. Treat `runId` as the idempotency key of one logical run: a repeated `runId` must not execute twice. Code that calls a `FlowSource.run` directly passes both.
- Documents with empty labels or tags, mistyped or non-finite defaults, empty structured steps, or placeholders inside longer strings or in keys are now refused.
- `runFlow` with a loaded document now rejects missing or mistyped values without calling the host, and refuses a document whose `id` differs from the selected request's unless `FlowSource.isAlias` returns `true`.
- `parseFlow`, `prepareFlow` and `runFlow` take a document as JSON data when it is loaded: values JSON cannot represent are converted as JSON converts them (YAML `.inf` or `.nan` becomes `null`; `undefined` and functions are dropped from objects and become `null` in arrays), though a non-finite parameter default is refused as an invalid parameter, and a document that cannot be serialised, such as one with a cycle or a BigInt, is refused (`Invalid flow data`). What the user reviews is that data, and `FlowSource.run` receives its own copy of it. With a loader configured, a load that returns nothing is an invalid document rather than a run without one, and `prepareFlow` returns the caller its own copy of the document.
- `flow-changed` and `flow-identity` are new client-reserved problem ids: hosts must not use them.
- Added, without breaking anything: the public type `FlowRunContext` (`{ runId }`, the fourth argument of `FlowSource.run`); the optional `FlowSource.isAlias(selectedId, documentId)`; and `useFlows().run(id, values, options?)`, which takes the same `options` as `runFlow` (`runId`, `reviewed`).
