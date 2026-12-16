---
"@appsolutely-io/waypoint": patch
---

Announce the terminal outcome of a reply that was already being written when the conversation loaded. Loading stays silent, text deltas stay silent, and completed history is not announced. Reloading during writing still announces the subsequent completion or failure once, in either skin and shipped language. No host changes are required.
