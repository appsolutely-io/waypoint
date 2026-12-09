---
"@appsolutely-io/waypoint": patch
---

`client.sendFeedback` now refuses a reply the host ended as failed or unavailable, reported as `refused` with id `message-feedback`: the same replies the default message actions offer no rating on. Before, such a rating reached the `feedback` port (resolving `true` when the port took it). A stopped reply can still be rated.
