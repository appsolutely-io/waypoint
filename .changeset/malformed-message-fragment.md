---
"@appsolutely-io/waypoint": patch
---

Ignore a page address fragment that is not valid percent-encoding instead of throwing from the transcript's link handling, so opening a page or changing its address with such a fragment no longer interrupts the chat. A fragment that names a message already loaded in the current page instance still shows that message.
