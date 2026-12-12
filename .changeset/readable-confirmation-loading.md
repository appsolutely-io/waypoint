---
"@appsolutely-io/waypoint": patch
---

Keep failed confirmation downloads and renderers within their own panel, with Retry that preserves keyboard focus. Wait for readable step values before allowing an incomplete confirmation to apply changes, and check visibility again when pressed. Wrap long values in either text direction and announce consecutive confirmation replacements.

Exhaustive `Record<MessageKey, string>` dictionaries and formatters must handle `chat.confirmationUnavailable` and `chat.confirmation.valuesUnavailable`, or fall back to the shipped formatter for unhandled keys. `chat.confirmation.valuesUnavailable` is part of the lazily loaded `ConfirmationCatalogue`; standalone English and Simplified Chinese catalogues include both keys.
