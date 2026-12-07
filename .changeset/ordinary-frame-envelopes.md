---
"@appsolutely-io/waypoint": patch
---

Validate ordinary frame envelopes consistently in streaming subscriptions and the finite-input decoder, rejecting missing or mistyped fields and negative or noninteger sequences before they reach the client. Invalid ordinary frames follow transport parse-error handling, while step frames keep their existing handling.
