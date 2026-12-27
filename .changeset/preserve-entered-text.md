---
"@appsolutely-io/waypoint": patch
---

Suggestions append to existing text or fill an empty composer, preserve attachments and move the caret to the end. While sending with nonempty input, they remain focusable but unavailable with a sending reason. Submitted text stays until acceptance. After leaving and returning during a send, suggestions append normally and the modified draft stays after acceptance or refusal. A successful click series inserts once. Holding Enter after a suggestion neither types nor sends until release; a separate press behaves normally.

Drafts, unwritten messages and restored-file requirements survive conversation changes when storage fails or is absent, for the client's lifetime. Returning retries storage writes without resending messages. Each write stays with its conversation. Acceptance clears only unchanged submitted input, including forms accepted after navigation; newer input stays. Restored text appends once to the current stored draft. Ordinary writes already handed to storage keep later-commit-wins, even with a following send. Failed or unstarted draft/restored-text writes replayed with a send can still replace another tab's draft; restored text added during the send check can retain accepted text. Dispose releases retained state; reloads need working storage.

Failed edits keep entered text and a nearby reason. An editor's shown problem is not repeated beside the composer after retry, Cancel or remounting the chat; unrelated problems remain visible. Open edits survive navigation without taking focus. Acceptance clears only unchanged editor text; Cancel and dispose clear retained edits. Unchanged retries reuse request ids until another edit, regenerate or version selection succeeds for that message; requests still running keep their ids.

Rating requests and marks belong to the displayed answer version. Invalid optional numbers show a field reason and block Run and Enter until corrected or cleared. IME composition and a child's prevented Escape keep drawers open; ordinary Escape still closes them.

Hosts forwarding `editMessage` as `Promise<void>` must await without returning its value, or map it to `undefined`: the factory now returns a boolean. `true` means accepted even if the following read fails; `false` or rejection keeps an unchanged editor open. Custom clients returning `void` remain compatible through `Promise<boolean | void>`. Deduplicate edit requests by `clientReplyId`.

Save and forward optional `FeedbackInput.versionIndex` with ratings. Numeric primitives must forward `InputChangeDetails.badInput` from native validity, including empty invalid values. Directly assigning `onChange` to `(value: string, event: ChangeEvent<HTMLInputElement>) => void` now fails type checking: wrap string controls as `onChange={(value) => onChange(value)}`; numeric wrappers also pass `{ badInput }`. Calling only `onChange(value)` remains supported. Custom catalogues need `chat.block.numberInvalid` with `{field}`.
