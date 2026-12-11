---
"@appsolutely-io/waypoint": minor
---

Use one exact combination grammar for composer focus, send and Back to latest. Extra modifiers no longer activate bare focus/send bindings. Configure `send: "Mod+Enter"` explicitly for Command+Enter on Apple platforms or Control+Enter elsewhere; bare Enter then stays ordinary input. Shift+Enter always remains a newline, and non-Enter Shift combinations are supported. Invalid bindings do nothing and warn outside production.

Shortcut events and active focus must belong to the current chat. Editable fields, key-owning widgets, handled keys, IME composition and open modal drawers retain their keyboard ownership. The deprecated `global` option remains accepted and ignored.
