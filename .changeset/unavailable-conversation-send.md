---
"@appsolutely-io/waypoint": patch
---

A message with files is no longer queued when its conversation becomes unavailable while those files are being prepared for upload. Before, a draft such as "Hello" with a file was still queued in that case; now `client.send` resolves `false` with no problem of its own and the draft stays, as for any send made while the conversation is unavailable.
