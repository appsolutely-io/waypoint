---
"@appsolutely-io/waypoint": patch
---

Warn that a failed step request in a legacy plan may have taken effect if the plan read fails or still shows Running. The warning keeps any current Problem in place and offers no action. Custom `problemText` must recognize the reserved `needs-attention` / `plan-read` pair before its general rules. Ordinary failed plan reads with the same id still offer Retry when unavailable or rate limited.
