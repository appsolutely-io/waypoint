---
"@appsolutely-io/waypoint": patch
---

Keep failed confirmation downloads and renderers within their own panel, with Retry that preserves keyboard focus. Wait for readable step values before allowing an incomplete confirmation to apply changes, and check visibility again when pressed. Wrap long values in either text direction and announce consecutive confirmation replacements.

Exhaustive `Record<MessageKey, string>` dictionaries and formatters must handle `chat.confirmationUnavailable` and `chat.confirmation.valuesUnavailable`, or fall back to the shipped formatter for unhandled keys. `chat.confirmation.valuesUnavailable` is part of the lazily loaded `ConfirmationCatalogue`; standalone English and Simplified Chinese catalogues include both keys.

### Upgrading

- Complete host dictionaries and formatters add `chat.confirmationUnavailable` and the lazy `ConfirmationMessageKey` entry `chat.confirmation.valuesUnavailable`, or delegate unhandled keys to a shipped formatter. Confirmation tests must wait until the required values render before expecting Confirm to be available; a failed download/render now keeps its Retry within the confirmation panel.
