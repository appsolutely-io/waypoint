---
"@appsolutely-io/waypoint": minor
---

Halt accepted plan execution safely when a step-up adapter or plan shape check throws, submitting Stop and reading host facts without retrying writes. Validate the complete intent reply contract before adopting a result, retaining uncertain delivery for malformed replies.

### Upgrading

- Protected-plan hosts and `plans.intent` test doubles must return the complete `PlanIntentReply`, not just matching ids and a result: include non-negative safe-integer `capturedRound`, `effectiveRound` and `slotVersion`, a known `phase` and `result`, and nonempty notice `keys` of at most 64 Unicode characters each. Optional target, winner, disposition and final-history fields must match their declared shapes; omit undeclared fields. A malformed reply now reports `unavailable` with id `intent`, leaves delivery uncertain and reads the plan instead of adopting the reply. Correct the adapter or fixture; do not interpret that uncertainty as proof that the host rejected the intent.
- A throwing step-up adapter during an accepted run now halts dispatch, submits Stop with cause `step-up-failed` and reads the plan; a plan-shape exception follows the halt path with `plan-changed`. Hosts must accept these existing interruption causes and return authoritative step outcomes. Tests that expected execution or heartbeats to continue after either exception must expect the halt/read-back path; the client does not retry writes or request Undo automatically.
