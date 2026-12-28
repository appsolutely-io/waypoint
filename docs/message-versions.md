# Message versions

The chat's default `messageActions` part offers Copy, and Regenerate, Edit and the "‹ 2/3 ›" version walk when the client has a `versions` port. A host that wants other controls, or another look, passes its own part, which replaces the defaults. The library supplies the pieces they need and keeps them safe to call.

## The port

A host that lets users edit, regenerate or switch message versions passes a `MessageVersionPort` as `versions`:

```ts
import {
  createWaypointClient,
  type MessageVersionPort,
} from "@appsolutely-io/waypoint";

const versions: MessageVersionPort = {
  edit: ({ conversationId, messageId, clientReplyId, content }) =>
    api.editMessage(conversationId, messageId, content, clientReplyId),
  regenerate: ({ conversationId, messageId, clientReplyId }) =>
    api.regenerate(conversationId, messageId, clientReplyId),
  select: ({ conversationId, messageId, clientReplyId, index }) =>
    api.selectVersion(conversationId, messageId, index, clientReplyId),
};
const client = createWaypointClient({ ...config, versions });
```

The client calls it through `client.editMessage(id, content)`, `client.regenerate(id)` and `client.selectVersion(id, index)`. Each refuses what does not fit (edit on a user message only; regenerate on an assistant message the client can ask for again, through the `versions` port or a reply failure that allows a regenerate, so not a reply whose reply failure is no longer the active one, for example after a newer version of it started; an index within `versionCount`) with the `refused` / `message-version` problem and calls no port, does nothing once the client is disposed, sends one request with one stable `clientReplyId` for identical calls while one is in flight (the host deduplicates retries by that id), and reads the conversation again after the host answered, so the transcript always shows the host's versions. In a form-fill conversation `editMessage` and `selectVersion` are refused with the same problem, and `regenerate` does nothing and reports nothing. A call identical to one in flight joins it before any of these checks, also when the conversation turned to form-fill meanwhile.

After an accepted edit, selection or recovery, the client reads the conversation again if that conversation is currently shown, including after leaving it and returning while the request was pending. Acceptance from a prior visit is a hint, following the same scheduling rule as a host invalidation: only the newest refresh of the current visit can hold it. Waiting hints coalesce into one trailing read, uniting selected message ids; the current caller receives its own answer before that read starts. Superseded refreshes, background reads, direct agreement-replacement reads and older-page reads do not block hints. A hint can retire an older-page read, while a hanging newest refresh still holds a hint. After the reads finish, the host's accepted text is shown even if an earlier response contained old text. A prior-visit hint never takes over the current caller's read or supplies its result; combined with an ordinary hint, ordinary failure and draft-persistence rules apply. Another conversation and disposal prevent this read. A conversation that turned to form-fill is still read again, preserving the current form request, field edits and instruction draft. Problems and other action effects still belong to the visit that dispatched the request: late acceptance does not clear a newer problem, complete a newer action or run a retired confirmation. Accepted messages and replies also refresh the matching current conversation after a visit change. If this read fails for an action from a prior visit, it keeps any currently shown problem; without one, it reports the read failure. Reads for the current visit retain their usual error reporting. An accepted action from a prior visit queues this read without waiting for it to start or finish; current-visit actions still wait for their read. This background read writes the whole queued batch only when it contains no draft or restored-text edit; otherwise it writes none of that batch. All queued operations then wait in order for an ordinary write, keeping a sent text and its source from being stored twice and preventing an unstored add from reappearing after its removal. Background writes take only queued operations; staged withdrawal and dismissal belong to an ordinary write. A staged operation remains available until a write containing it succeeds or its own call ends. A background storage failure follows its own problem-preservation rule and leaves queued operations available for retry. An ordinary write runs afterward with the current queue and staged operations, reporting its own failure if it fails; its success does not turn the earlier background failure into a user-write error.

History walks follow every conversation read, including acceptance hints, when an older page is overtaken. Adopting a read retires pages based on the replaced history within the same generation without reporting a page problem: Load older returns false, and a message walk continues from the adopted history. A refresh overtaken by navigation keeps its original conversation identity in the superseded result. A read for a conversation id that no longer matches the current conversation is superseded before its content, history page or problem can be adopted.

If restored text could not be saved before leaving, returning may find another tab's newer draft. An unsent restored edit holds back only the later discard of that same item, leaving its original text available in the restored list. Earlier discards, discards of other items, and discards after an ordinary typed draft still take effect. A newer edit of the same item that remains in the current visit, was recorded in storage or was sent retires an older edit's discard protection, so the text is not kept in both the draft and the list. An edit already recorded in storage does not hold back its discard, even if the acknowledgement of that write was lost. Once its text is in a pending message or an accepted form, the restored edit does not hold back its discard.

When a message is queued or the host accepts a form, the client records an item's removal again only if the restored edit that put its text into the sent draft was captured when Send was pressed and the person discarded that item. That captured edit remembers a discard made before or after that press, even if a navigation or return write has since removed the original operations. If the person restores the same item again after Send, that second edit is unsent and follows the unsent-text rule: when returning drops it in favor of another tab's draft, the item stays in the restored list even when the earlier send is accepted. A message refused before it is queued, or a form refused or left unanswered by the host, does not repeat a discard; an item the person never discarded stays available. This keeps a write already in progress from bringing back a discarded source after its text was sent.

The factory client's `editMessage` resolves `true` once the edit port accepted the request, even when the conversation read after acceptance fails, and `false` when it was refused, failed or was not dispatched. `WaypointClient` declares `Promise<boolean | void>` so custom clients returning `Promise<void>` remain assignable; the stock editor treats only `false` or a rejected promise as failure, and keeps legacy `undefined` as success. A failed edit keeps its text and an adjacent reason, with Send available. Sending unchanged text again reuses its `clientReplyId`, so the host must answer it as a replay without applying the edit twice. Changed text is a new deliberate edit with a new id. An accepted edit keeps the original message id; it creates a new version of that message rather than a new message. An accepted edit, regenerate or version selection retires the remembered ids for the same message's other settled edits and selections; a still-running operation retains its id if its result is unknown: after a failed A and an accepted B, deliberately requesting A again is a new operation. Text changed while a request is pending stays in the editor. A failed read after accepted delivery closes an unchanged editor and reports the read failure, without replaying the edit.

The default React editor retains open edits in memory per client, conversation and message. Returning restores the open editor and text without moving focus into it. Acceptance removes only text still equal to what was sent, including acceptance while another conversation is displayed; newer text stays. Cancel and client disposal clear the retained edit. Once shown beside the editor, that exact problem is not repeated in the composer, including after Cancel or remounting the chat. A different client problem retires this presentation even while the chat is unmounted; client disposal clears it. This memory does not survive a reload. The host must keep the message id when editing it; if the message disappears or gets another id, its retained text has no editor until the original id returns and otherwise remains only in memory until client disposal or reload.

## Selected history during a live reply

A successful selection establishes a historical display only when that selection's own conversation read adopts an explicitly older message body than the live reply. The requested index alone, a failed read, a superseded request or a cached page body cannot establish it. Failed reselection keeps the preceding display. Ordinary reads of that historical body update it; a live or newer body returns the message to ordinary reconciliation. Covering absence, a missing conversation, a visit change and disposal discard the display.

The selected host body supplies text, blocks, steps, status, version counts and message actions to every snapshot consumer. The live reply continues in its existing store underneath it, so returning live applies read precedence once without replaying deltas. Writing history has its own inactivity deadline and Keep waiting period; hidden live progress cannot postpone that deadline. Reconnect and agreement replacement preserve a valid selection and use the live store for attempt inference.

Regenerate and recovery Retry share an in-flight request for the same selected version and use distinct request identities for different selected versions. Other actions retain their existing coalescing keys. A writing historical body can offer Stop while its underlying live target remains stoppable. The wire target remains the live attempt; only the exact historical display on which Stop was pressed receives its local stopped status and frozen text at dispatch. The live reply separately retains its own text captured at dispatch, so returning live while it stays frozen never substitutes historical text. Selecting another body, even the same numbered version in a new read, does not inherit that projection. A Stop pressed before selecting history never freezes the new historical display. If the host definitely refuses that Stop, the first read that catches up with the host releases the exact historical display it froze and no other, without switching versions or overwriting a different selected host body. A read that catches up while a history display is shown releases the live reply only when no stream frame was hidden and Stop was pressed on the live reply; otherwise the live reply stays stopped, with Stop not offered for it, until the next read of the live version fetched after the last hidden frame.

## Feedback

A host that takes ratings of replies passes a `FeedbackPort` as `feedback`. The default actions then show Good response and Bad response on each finished reply, and the pressed one stays marked. A reply the host ended as failed or unavailable is not rated, copied or regenerated from its actions; Retry, in the reply row, asks for it again (with a `versions` port; without one the row offers no Retry):

```ts
const client = createWaypointClient({
  ...config,
  feedback: {
    send: ({ conversationId, messageId, clientReplyId, rating }) =>
      api.rateReply(conversationId, messageId, rating, clientReplyId),
  },
});
```

`client.sendFeedback(id, rating)` refuses a message the default actions do not rate (a user or notice message, a reply still being written, a reply the host ended as failed or unavailable, or an id not in the conversation) with `refused` / `message-feedback`, rates a stopped reply, sends one request with one `clientReplyId` for identical ratings in flight, reports a failure, and resolves with whether the port took it.

`FeedbackInput.versionIndex` is optional and identifies the numbered answer visible when the rating was pressed. Forward it to the host's rating storage so ratings of different versions remain distinct; unnumbered answers omit it. The client captures the visible version before lazy loading and refuses a target that changed before dispatch. Identical in-flight ratings share a request only for the same version (or the same unnumbered content). The default component keeps a small local map of ratings by version index, so revisiting a version restores its own mark; it does not store ratings in the client. With no version index, changing the answer's text clears the mark, and a late rating of the old text cannot mark the new answer.

## Your own controls

The `messageActions` part is rendered for every message with its data, `{ message: { id, role, status, versionIndex, versionCount } }`, so a host part knows which message it is on. `versionWalk(message)` gives the index, the count and the previous and next index, or `null` when there is only one version.

A complete part is in [`examples/message-versions.tsx`](examples/message-versions.tsx); the repository's tests render it as written. It shows Previous version and Next version when there are several, Regenerate on assistant messages and Edit on user messages, and it:

- makes its buttons unavailable (`aria-disabled`, so they keep focus) while its own call is in flight, and while the message's `status` is `writing` (a new version is still streaming);
- edits only sent user messages: a send still queued in the outbox is withdrawn from the chat's own controls, never edited;
- leaves every authority with the host: it calls the client, and the transcript shows what the next read says.

The example keeps an open edit only while its message is shown, so leaving the conversation drops the typed text; the built-in controls keep it. A host that needs this keeps the text outside the component, per client, conversation and message id, and clears it when the client is disposed.

When a start does not supply a version number, `versionIndex` and `versionCount` keep the previous read's values until the next read. If the subscription's effective version is known and a read explicitly reports a newer version, its status, text and steps cannot be overwritten by that older attempt, including when its mark is retired. Explicitly older starts are rejected only when the current effective version is known. An unnumbered start over a writing reply restarts that reply; when its effective version is known, subsequent text belongs to it. Unknown attempts retain their existing inference: numbering a read alone does not identify an earlier unnumbered start and cannot guarantee isolation from its body clear. Reads of lower or the same version keep their ordinary precedence and mark reconciliation. Use the existing start and read version fields consistently, as in the [paired example in the reply protocol](reply-protocol.md#streamed-replies-and-read-versions); `message.end` has no version field. Saved read statuses and ends following ignored starts retain the version ownership specified in the [streamed reply and read rules](reply-protocol.md#streamed-replies-and-read-versions).

```tsx
import { WaypointChat } from "@appsolutely-io/waypoint/react";
import { MessageVersionActions } from "./examples/message-versions";

<WaypointChat
  client={client}
  parts={{ messageActions: MessageVersionActions }}
/>;
```
