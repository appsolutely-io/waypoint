---
"@appsolutely-io/waypoint": patch
---

Keep step values available until a complete confirmation actually renders, including after a failed download or renderer error. Preserve the focused Refresh control across confirmation replacements and isolate step comparisons so their arrow points from the old value to the new one in either text direction.

Exhaustive message dictionaries and formatters must handle `chat.confirmationUnavailable` and `chat.confirmation.valuesUnavailable`, or fall back to the shipped formatter for unhandled keys. The latter loads with `ConfirmationCatalogue`.
