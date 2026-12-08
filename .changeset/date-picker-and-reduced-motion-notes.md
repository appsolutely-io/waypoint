---
"@appsolutely-io/waypoint": patch
---

The antd skin's date picker now tells assistive technology what the other fields already do: its input carries the ids it is given in `aria-describedby`, `aria-invalid="true"` and the error status when `invalid`, and `aria-required="true"` when `required`. The picker's own invalid mark for typed text that does not parse is kept.

A correction to the 0.1.1-next.0 notes on reduced motion: under `prefers-reduced-motion: reduce`, one thing in the chat still animates. A reply being written fades in by opacity for 240 ms, once, when it first appears or, if the preference turns on while it is written, on its next update after that; it never moves or appears a word at a time, and text added after the fade appears whole at once. Everything else is still, including the dot of the "Writing" indicator, which does not pulse under reduced motion.
