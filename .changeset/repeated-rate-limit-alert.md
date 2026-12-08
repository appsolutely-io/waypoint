---
"@appsolutely-io/waypoint": patch
---

Publish a new wait alert when a Retry after a rate-limit wait is rate-limited again, so focus follows the second wait, and keep a wait alert until every running wait has ended. A repeated alert keeps focus's way back to where it was before the first alert (#50).
