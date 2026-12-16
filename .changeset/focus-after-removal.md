---
"@appsolutely-io/waypoint": patch
---

Keep a usable keyboard position when chat controls disappear. Stopping a reply, switching conversations or accepting a form answer sends focus from the removed or disabled control to that chat's composer, falling back to its transcript when the composer cannot take focus. Focus elsewhere stays where the user left it.

A replacing client's failed read hands focus from its disabled composer to a visible transcript or conversation problem when the transcript has no rendered size. Returning to an earlier client does not let its old saved-request run or conversation choice move focus. Saved-request drawers also keep their opening focus under React StrictMode. These fixes apply to both the neutral and Ant Design skins and require no host API changes.
