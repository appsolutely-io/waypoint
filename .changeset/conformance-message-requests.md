---
"@appsolutely-io/waypoint": patch
---

Send complete schema-defined messages in the host conformance suite, including protocol 1.0 compatibility traffic without an agreement, and retain the same reply id on replay. Normalize trailing slashes on HTTP and stream base URLs.

Hosts that newly fail replay checks must return successful 2xx responses with the same string message id and show exactly one user message with the scenario's unique content after bounded polling and a second read one poll later. These replay checks do not require id echoing from legacy hosts. The plan refusal scenario now requires an actual 4xx step response, no successful outcome for the refused step, a plan that is not completed, and no automatic Undo. Form hosts must return 4xx for deliberate non-low-input, wrong-subject-child and general-message refusals, retain the existing typed general-message refusal, and store no corresponding result, child or message; existing reads are checked for these side effects. A 5xx no longer counts as a deliberate refusal.

Unavailable or non-SSE drop streams are reported in `skipped` as `drop then refetch stream`; the authoritative conversation refetch is still required and proxy buffering alone does not fail the host.
