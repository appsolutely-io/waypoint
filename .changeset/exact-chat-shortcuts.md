---
"@appsolutely-io/waypoint": minor
---

Use one exact combination grammar for composer focus, send and Back to latest. Extra modifiers no longer activate bare focus/send bindings. Configure `send: "Mod+Enter"` explicitly for Command+Enter on Apple platforms or Control+Enter elsewhere; bare Enter then stays ordinary input. Shift+Enter always remains a newline, and non-Enter Shift combinations are supported. Invalid bindings do nothing and warn outside production.

Shortcut events and active focus must belong to the current chat. Editable fields, key-owning widgets, handled keys, IME composition and open modal drawers retain their keyboard ownership. The deprecated `global` option remains accepted and ignored.

### Upgrading

- Hosts relying on Ctrl+Enter or Command+Enter matching the default bare `Enter` must set `shortcuts={{ send: "Mod+Enter" }}` explicitly; bare Enter then stays input. Focus and send now require every modifier in the binding and reject extra modifiers. Configure each action with `Mod`, `Ctrl`, `Alt`, `Shift` or `Meta` plus a `KeyboardEvent.key`, joined by `+`, or `false` to disable it; a literal `+` cannot be bound. Invalid strings no longer produce a binding and warn outside production. `Shift+Enter` always inserts a newline, even if configured as the send binding.
- Shortcut tests must focus the composer before sending, or focus a non-editable element of the same chat for focus/latest, and dispatch the key from that chat. Handled events, IME composition, key-owning widgets and open modal drawers must keep their keys. Remove any expectation that `shortcuts.global` enables page-wide handling; it remains accepted but ignored.
