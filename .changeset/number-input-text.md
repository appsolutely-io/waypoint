---
"@appsolutely-io/waypoint": patch
---

Number fields for saved requests and form drafts keep decimal zeroes, negative fractions and exponent notation when they mean exactly the same decimal number as the stored value, in both skins. If rounding or underflow changes the value, the field shows the stored number so the displayed and submitted values agree.
