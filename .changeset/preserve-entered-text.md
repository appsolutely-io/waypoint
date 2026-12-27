---
"@appsolutely-io/waypoint": patch
---

Suggestion buttons append to existing input instead of replacing it. An empty or whitespace-only composer is filled, existing trailing whitespace is kept, and the caret moves to the end without changing selected attachments or sending a message.

Drafts and unsettled messages survive conversation changes when storage fails or is not configured, including explicit clears and restored-file requirements. A send clears only the captured input, distinguishing new edits from a retry of the same storage write; typing new text and then restoring its original spelling still keeps the new draft. Returning retries unwritten storage operations and reports a continuing write failure in that conversation; it does not resend messages automatically. A newer draft written by another tab wins. Retained records and operations live only as long as the client and are released on dispose; reloads still need working storage. Fully written records are not kept in a second cache.

Failed message edits keep the editor, entered text and a nearby reason, with Send available for retry. Unchanged retries reuse their request id; accepted edits retire earlier edit ids for that message. The factory client returns `true` after acceptance, including when the read afterward fails, and `false` on failure or refusal, including when the action code could not load. The interface permits `Promise<boolean | void>` so existing custom clients returning `void` remain compatible; only `false` or rejection keeps an unchanged editor open. Text typed during a request stays in the editor. Hosts must deduplicate edit requests by `clientReplyId` as documented.

Feedback carries optional `versionIndex` for the answer visible when pressed. Hosts should save and forward it with the rating. Rating requests and pressed marks are separate for each numbered version; unnumbered marks clear when answer text changes. No additional client-wide rating store is introduced.

Optional numeric flow parameters reject invalid entries instead of treating them as omitted or silently running with a default. A reason is displayed beside the field and Run and Enter stay blocked until it is corrected or really cleared. Custom numeric input primitives should accept the optional second `onChange` argument, `InputChangeDetails`, and forward `validity.badInput` from native input events, including empty-valued invalid input; existing one-argument primitives remain assignable. Both bundled skins handle this and avoid duplicate callbacks. Complete custom message catalogues should include `chat.block.numberInvalid`.

Escape used to cancel IME composition no longer closes bundled drawers or discards entered values. A child control's prevented Escape is also respected. Ordinary Escape still closes and restores focus, and explicit Cancel and close controls remain available.
