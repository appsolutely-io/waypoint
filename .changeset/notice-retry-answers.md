---
"@appsolutely-io/waypoint": patch
---

The notice after a conversation's messages answers a press of Retry. It shows that it is loading, and when the missing part arrives and the notice leaves, focus goes to the messages instead of being lost. One press asks again for every part of the conversation that is missing and draws again every message that failed to render. A request the chat makes by itself no longer looks like a press of Retry. A reply being written while its formatting code is missing asks for it again once, when the reply is complete, instead of with every piece of text.
