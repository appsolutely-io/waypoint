---
"@appsolutely-io/waypoint": patch
---

Retry unreadable conformance observations within their original poll/deadline bounds and retry keyed positive sends with the same immutable envelope. Keep readable final verdicts immediate; only this turn's explicitly unfinished reply and an uninterrupted running plan may wait for completion. Preserve copy polling, refusal observations, held-text opportunities and the core runner's canonical-write guards.

This deliberately tightens four checks: **heartbeat refusal**, **reused message id**, **missing, negative or fractional `createdAt`**, and **a forbidden result stored under another request id**. The timestamp and forbidden-result checks enforce existing published schema and refusal requirements. Distinct messages in one conversation MUST have distinct ids; a replay keeps the original id. Message receipts are scoped by conversation and immutable JSON value, excluding Stop and card receipts.

Renewal now judges `POST /plans/:id/heartbeat`: 2xx succeeds, missing routes 404/405/501 are reported once as unverified coverage, transient answers retry within the bound, and persistent or definite refusal prevents subsequent writes. A skipped item check cannot hide renewal refusal. Missing-token confirmations may receive a definite schema refusal; wrong and reused tokens still require 409. General form policy refusals are judged by status and absence of effects without imposing a particular problem code.

Bound the confirmation wait before both runner invocations. Only the forward run scenario accepts an already completed plan without running; Undo that is not running proceeds directly to its existing item verdict. Retain interruption reasons that prevent completion. Preserve form and plan failures and skips when the whole run ends, and report EOF or silence before the checked stream start as skipped coverage. Unjudged negotiation failures name their unverified check without imposing a new status failure; a successful legacy answer without an agreement remains silent. Increasing observation bounds may require a larger whole-run bound; all defaults are unchanged.
