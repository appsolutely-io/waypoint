---
"@appsolutely-io/waypoint": patch
---

Handle automatic conversation-read failures and their cleanup without unhandled rejections when a platform callback also fails. Console diagnostics retain the original error; direct refresh calls still reject with that error. Automatic agreement renewal follows the same rule.
