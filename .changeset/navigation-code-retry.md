---
"@appsolutely-io/waypoint": patch
---

Ask again for the message-navigation code after it failed to load. `navigateToMessage` kept the failed download for the rest of the page's life, so every later admitted navigation resolved `unavailable` at once without requesting the chunk again. Now a later admitted `navigateToMessage` call asks for the code again, while calls made while one download is pending still share it; after a successful download, subsequent calls reuse the loaded code. Some browsers keep a failed module download themselves, and then a page reload is still needed.
