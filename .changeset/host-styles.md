---
"@appsolutely-io/waypoint": minor
---

Limit package styling to stock library elements. Host slot contents, cards, extra panels, custom renderers, replacement controls and host-created `.waypoint` containers provide their own styles. Ordinary inherited properties, custom properties and the antd theme context still reach host descendants.

Native control styles tie selectors such as `.app button`, so a later host rule can set background and text color together. Most non-control styles can lose to broad application selectors such as `.app div`, `.app ul`, `.app h2` and `.app span` where previous package rules won. General keyboard focus and chat layout modes keep their existing precedence. Stock control dimensions, choice-option margins and compact outline targets are preserved. Native buttons retain a dimensioned box under an `all: unset` reset.

The package stylesheet draws a darker 2px focus ring on stock buttons and the date picker when loaded after antd's styles. When antd's styles load later, stock buttons use antd's focus ring. Unavailable default actions retain their muted text and paired background under host button colors. Inside a drawer, the stock date popup keeps its navigation arrows and 44px-tall targets on a coarse pointer without styling a host's picker. When a host uses `antdPrimitives.drawer` without `closeLabel`, the close button moves to the end of the header and uses the chat's close label.

Give host containers and controls their own CSS classes, or use stock primitives. Narrow broad application selectors to host-only classes; importing the package stylesheet later does not defeat a more specific rule. The stylesheet stays unlayered. Hosts may explicitly place it in a CSS layer, where unlayered application resets take precedence.
