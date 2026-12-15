---
"@appsolutely-io/waypoint": patch
---

Ask again for the code that reads a conversation in pages after it failed to load. The client kept the failed load for as long as it lived, so Retry on "This conversation could not be loaded." failed at once without a request. Now each Retry, refresh or later read requests it again. A browser that keeps a failed module for the life of the document still needs the page reloaded.
