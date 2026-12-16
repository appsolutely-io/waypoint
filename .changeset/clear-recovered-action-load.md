---
"@appsolutely-io/waypoint": patch
---

Clear the client's on-demand action load problem when a repeated action successfully loads the code, provided that failure was already reported when the load started. A report that arrives during loading remains visible, including a newer failure from the same part. The conversation's error text and Retry control disappear after recovery in both skins, while a problem from a different part or a newer failure remains. A focused control removed with that problem hands focus to the same conversation's composer, or its transcript when the composer cannot take focus; focus elsewhere stays put.

Hosts need no configuration or API changes. Bundle size limits remain unchanged.
