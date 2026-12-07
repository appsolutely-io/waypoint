---
"@appsolutely-io/waypoint": patch
---

Validate ordinary frame envelopes consistently in streaming subscriptions and the finite-input decoder, rejecting missing or mistyped fields and negative, non-integer or unsafe sequences before they reach the client. Invalid ordinary frames follow transport parse-error handling, while step frames with invalid envelopes are ignored.
