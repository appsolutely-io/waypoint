---
"@appsolutely-io/waypoint": minor
---

Announce where unsent text remains when a host replaces the chat's client. If the previous composer held text with non-whitespace characters, the existing polite status says that the conversation switched and the earlier input stays in the previous conversation. Empty and whitespace-only drafts stay silent without changing their stored text. The notice is delivered at most once per replacement, including under StrictMode, and a superseded replacement cannot deliver a stale notice. Draft storage and focus behavior are unchanged.

### Upgrading

Hosts supplying a complete custom message catalogue or formatter must add `chat.draftLeftBehind`. Its default English text is “Conversation switched. Your earlier input stays in the previous conversation.” The shipped Simplified Chinese text is “已切换对话，之前的输入留在原对话里。”

Alternatively, delegate this key to the built-in English formatter or use waypoint's default formatter. Hosts already using the built-in catalogues need no changes. A missing key in a custom catalogue does not automatically fall back to English.
