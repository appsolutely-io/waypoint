---
"@appsolutely-io/waypoint": minor
---

While the conversation is unavailable, saved requests can no longer be run. `client.runFlow` and `useFlows().run` resolve with nothing and do not call the host's `flowSource.run`, both when the conversation was already reported missing and when it turns missing while a request's document loads. In the chat, a saved request's button stays focusable, says the conversation is unavailable and does nothing when pressed, the parameter form's Run says the conversation is unavailable and does nothing on Enter, a request without parameters no longer runs by itself once the conversation is gone, and a failed run's Retry is hidden until the conversation reads again.

### Upgrading

- A host that ran a saved request from an unavailable conversation (a 404 or 410 read) must switch to a readable conversation first. `runFlow` now resolves with nothing for it, as `send` already does.
- This refusal is a default the package owner can overturn: it treats running a saved request as a change a missing conversation cannot take, although a run opens another conversation.
