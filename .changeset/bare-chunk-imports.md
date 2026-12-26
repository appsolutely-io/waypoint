---
"@appsolutely-io/waypoint": patch
---

The published ESM files no longer import shared chunks they use nothing from. Bundlers print fewer `ignored-bare-import` warnings for the package, and native loaders fetch fewer files.
