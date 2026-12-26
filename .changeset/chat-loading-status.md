---
"@appsolutely-io/waypoint": patch
---

Announce Loading once per chat when initial recovery, plan, confirmation or saved-request code shows at least one ordinary Loading paragraph continuously for 500 ms from the first one appearing. Overlapping or replacement paragraphs share one polite status and deadline; fast loads stay silent, and the status clears when the last paragraph leaves. Hiding the chat with Activity or Suspense ends the wait; showing it again while code still loads can announce again after a new 500 ms wait. A hide and reveal within the same task clears the text without repeating an announcement already made. Ordinary loading text stays readable. Standalone components, outline, Retry, reply announcements and focus behavior retain their existing behavior. No host API or message changes are required. Screen-reader audio has not been verified.
