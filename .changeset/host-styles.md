---
"@appsolutely-io/waypoint": minor
---

Scope package CSS to library-owned elements so host slot contents, cards, extra panels, custom renderers and replacement controls no longer receive package rules through their nesting or class names. Keep the stylesheet unlayered, with low-specificity selectors and explicit protection for focus rings, antd drawers, unavailable actions and touch targets. Hosts can use the standard CSS import syntax to place it in a layer, with the usual cost that unlayered resets then take precedence.

What changes: native control properties share element-plus-attribute specificity, so a later `.app button` can set both its background and text color, including a native submit button inside the antd skin. Non-control rules weigh one attribute and can lose to broad application selectors such as `.app div`, `.app ul`, `.app h2` and `.app span` where the previous rules won. Host-created `.waypoint` containers no longer receive the package frame by class alone. Ordinary inherited properties, custom properties and the inherited antd theme context still reach host descendants.

What to do: give host containers and controls their own CSS classes, or use stock primitives. Narrow broad application selectors to classes used only on host elements. Importing the unlayered stylesheet later does not defeat a more specific selector. The ownership marker is internal and is not a host styling opt-in.

Preserve antd's button child structure and checkbox label geometry. Mark controls through their JSX props and select necessary vendor framing from stable adapter boundaries, without runtime descendant walks; host feedback and replacement renderers stay unmarked. The adapter boundaries also work with a custom antd class prefix.

The antd date field's inner input border changes from 1px to 0 and its stock fine-pointer picker height from 34px to 32px. The antd textarea retains its themed minimum, 32px with the default theme instead of 24px; coarse-pointer controls retain their 44px minimum. Move custom inner-input boundary or size rules to the `.ant-picker` wrapper or antd theme tokens; custom primitives provide their own styling. Native radio and checkbox options keep the margins of the browser, including host input-margin overrides. Existing panel, page, floating and sheet layout rules retain their dimensions and scrolling behavior.
