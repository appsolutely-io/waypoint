---
"@appsolutely-io/waypoint": patch
---

Keep every received HTTP status available to conformance checks when its body is empty, malformed or unreadable, returning `body: null` instead of misreporting no answer. Close stream bodies without waiting for them to finish.

Reject literal query or fragment components, including an empty `?` or `#`, in default HTTP and stream adapter base URLs before making a request. This tightens compatibility: query-routed base URLs such as `http://host/i.php?route=`, which could previously answer some requests, are no longer accepted by these default adapters. A host that routes through its query supplies its own request adapter and, when needed, its own stream adapter. Trailing slashes and encoded path characters remain supported; custom adapters' unused base URL metadata is unaffected.
