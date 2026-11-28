---
"@appsolutely-io/waypoint": minor
---

Back to latest has a key binding, `shortcuts.latest`, by default `"Mod+ArrowDown"` (Command on Apple platforms, Control elsewhere). Pressed inside the chat, outside fields and while no modal drawer is open, it does what the button does while the transcript is scrolled up: it goes to the latest message, pins the transcript and moves focus to it. The button carries `aria-keyshortcuts`, and a muted hint beside it (`⌘↓` or `Ctrl+↓`) shows the binding on fine pointers while focus is not in a field or a widget that handles its own keys; the hint is hidden from assistive technology, so the binding is said once. The key is left to fields, to widgets that handle their own keys, and to a key something in the chat already handled. A binding that does not parse binds nothing and is named in a console warning outside production builds. The hint's words are the new message key `chat.latestShortcut` (`"{keys}"`), so a host can reword them. `ButtonProps` gains an optional `aria-keyshortcuts`.

### Upgrading

- Inside the chat, outside fields, Mod+ArrowDown now goes to the latest message while the transcript is scrolled up; pass `shortcuts={{ latest: false }}` to keep the key for the page. That also removes the hint and `aria-keyshortcuts`.
- Back to latest now shows the binding as a hint beside it on fine pointers, and `[data-back-to-latest]` is a flex row; a host style that set its display must allow for the hint.
- A host `format` function that lists every key must add `chat.latestShortcut`.
- A skin's `Button` primitive should pass `aria-keyshortcuts` through to its element, as both shipped skins do.
