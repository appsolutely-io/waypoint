// The form fill's extras, loaded with the first form: suggestions, fill
// reverts, the popup's status and its attachments. The fields and the
// popup work without them.
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
  type ComponentType,
  type ReactNode,
} from "react";
import type { FormDraft, FormSession, FormSnapshot } from "../core/form-fill";
import { supportsFormFill } from "../protocol/version";
import { addMessages, type FormatMessage } from "./i18n";
import { formEnglish, formSimplifiedChinese } from "./form-messages";
import { useHandoff } from "./focus";
import type { Period } from "./headless";
import { Value } from "./value";
import { blockEnglish, blockSimplifiedChinese } from "./block-messages";
import { context } from "./provider-context";
import { type ButtonProps, type PrimitiveComponents } from "./ui";
import type { PrivateAttachmentPort } from "./form-fill";
import {
  removeImages,
  type PopupMaterial,
  type PrivateImage,
} from "./form-material";
import type { FormSubject } from "../protocol/generated";
import type { WaypointClient } from "../core/client";
import type { ConversationSource } from "../core/form-fill";
import type { PopupGeneration } from "./form-generation";
addMessages(formEnglish, formSimplifiedChinese);
// The value words (an empty value as a dash) are the blocks' own.
addMessages(blockEnglish, blockSimplifiedChinese);
export { Value };
interface ChildCreationAttempt {
  id: string;
  parent: string;
  field: string;
  subject: FormSubject;
  conversationId?: string;
  busy: number;
}
const MAX_CREATION_ATTEMPTS = 100;
const creationAttempts = new WeakMap<
  WaypointClient,
  Map<string, ChildCreationAttempt>
>();
function creationsFor(client: WaypointClient) {
  let attempts = creationAttempts.get(client);
  if (!attempts) {
    attempts = new Map();
    creationAttempts.set(client, attempts);
  }
  return attempts;
}
function pruneCreations(attempts: Map<string, ChildCreationAttempt>) {
  for (const [key, attempt] of attempts) {
    if (attempts.size <= MAX_CREATION_ATTEMPTS) break;
    if (attempt.busy === 0) attempts.delete(key);
  }
}

const invalidCount = (snapshot: FormSnapshot) =>
  Object.values(snapshot.fields).filter(
    (draft) => draft.validation?.status === "invalid" || draft.localInvalid,
  ).length;

/** A fill's value for an edited field, with its own validation. */
export function Suggestion({
  name,
  draft,
  session,
  t,
  primitives,
  onReplace,
}: {
  name: string;
  draft: FormDraft;
  session: FormSession;
  t: FormatMessage;
  primitives: PrimitiveComponents;
  onReplace(): void;
}) {
  const B = primitives.button;
  const replacement = draft.replacement!;
  const invalid = replacement.validation.status === "invalid";
  const label = useId();
  return (
    <div
      role="group"
      aria-labelledby={label}
      data-suggestion=""
      data-wp-owned=""
    >
      <p id={label} data-wp-owned="">
        {t("form.suggested", { field: draft.label })}
      </p>
      <div data-wp-owned="">
        <Value value={replacement.value} t={t} />
      </div>
      {invalid ||
      replacement.validation.messages.length ||
      replacement.validation.guidance ? (
        <div className={invalid ? "wp-invalid" : undefined} data-wp-owned="">
          {invalid ? (
            <strong data-wp-owned="">{t("form.invalid")}</strong>
          ) : null}
          {replacement.validation.messages.map((message, i) => (
            <p key={i} data-wp-owned="">
              {message}
            </p>
          ))}
          {replacement.validation.guidance ? (
            <p data-wp-owned="">{replacement.validation.guidance}</p>
          ) : null}
        </div>
      ) : null}
      <div className="wp-actions" data-wp-owned="">
        <B
          onPress={() => {
            if (session.replace(name, replacement.revision, replacement.fill))
              onReplace();
          }}
        >
          {t("form.replaceIt")}
        </B>
        <B onPress={() => session.cancelReplacement(name, replacement.fill)}>
          {t("form.keepMine")}
        </B>
      </div>
    </div>
  );
}

/**
 * The fields' own polite status: the result of each Replace. A new `n`
 * replaces the words, so the same words twice are said twice.
 */
export function FieldsStatus({ text, n }: { text: string; n: number }) {
  return (
    <span role="status" className="wp-sr-only" data-wp-owned="">
      <span key={n} data-wp-owned="">
        {text}
      </span>
    </span>
  );
}
export const attentionText = (snapshot: FormSnapshot, t: FormatMessage) =>
  t("form.attention", { count: invalidCount(snapshot) });

type Attachment = PrivateImage;
/** What the popup lends its extras. */
interface PopupControl {
  session: FormSession;
  t: FormatMessage;
  primitives: PrimitiveComponents;
  attachments?: PrivateAttachmentPort;
  files: Attachment[];
  // The rows as they stand now (ahead of a render), and their setter.
  rows(): Attachment[];
  setRows(rows: Attachment[]): void;
  pending(): boolean;
  // One upload or removal at a time; the popup's own guard.
  claim(): boolean;
  release(): void;
  // The popup's scope: an older scope's result is dropped.
  scope(): number | undefined;
  admits(): boolean;
  // The request this popup sent and the host accepted, if it is pending.
  accepted?: string;
  // The request this popup sent, if any.
  sent?: string;
  generate(): void;
  say(text: string): void;
  status: string;
  // This popup's request whose draft could not be used.
  unusable?: string;
  // Why no request can be sent now (an unfinished entry), if any.
  blocked?: string;
  // Where focus goes when nothing of the extras is left to take it.
  messageField(): Element | null;
}
// A guarded action: focusable and described while unavailable.
function Guarded({
  B,
  reason,
  onPress,
  children,
}: {
  B: ComponentType<ButtonProps>;
  reason?: string;
  onPress(): void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <>
      <B
        aria-disabled={reason ? true : undefined}
        aria-describedby={reason ? id : undefined}
        onPress={reason ? undefined : onPress}
      >
        {children}
      </B>
      {reason ? (
        <span id={id} data-wp-owned="">
          {reason}
        </span>
      ) : null}
    </>
  );
}

/** A name for each file, unique among those listed. */
const uniqueName = (taken: readonly Attachment[], name: string) => {
  let candidate = name;
  for (let n = 2; taken.some((file) => file.name === candidate); n++)
    candidate = `${name} (${n})`;
  return candidate;
};
/** Uploads images one by one; a failure does not stop the rest. */
async function upload(control: PopupControl, files: readonly File[]) {
  const scope = control.scope();
  if (scope === undefined) return;
  const { t, attachments } = control;
  if (!files.length) return;
  const images = files.filter((file) => file.type.startsWith("image/"));
  // Files that are not images are skipped, and every status that follows
  // still says so.
  const skipped = images.length < files.length ? t("form.onlyImages") : "";
  const say = (...parts: string[]) =>
    control.say([...parts, skipped].filter(Boolean).join(" "));
  if (!images.length) return say();
  if (!attachments) return say(t("form.imagesHere"));
  if (!control.admits() || !control.claim()) return say(t("form.busy"));
  say(t("form.uploading", { count: images.length }));
  const added: Attachment[] = [];
  const failed: string[] = [];
  for (const image of images)
    try {
      const reference = await attachments.upload(image);
      added.push({ reference, name: image.name || "image", port: attachments });
    } catch {
      failed.push(image.name || "image");
    }
  if (scope !== control.scope()) {
    await removeImages(added);
    return;
  }
  // Uploads and removals run one at a time, so the rows now are the ones
  // this upload adds to; the count is what it actually added.
  const before = control.rows();
  const next = [...before];
  for (const file of added)
    if (!next.some((kept) => kept.reference === file.reference))
      next.push({ ...file, name: uniqueName(next, file.name) });
  control.setRows(next);
  control.release();
  const count = next.length - before.length;
  say(
    count ? t("form.attached", { count }) : "",
    ...failed.map((name) => t("form.attachFailed", { name })),
  );
}

/** The popup's status, fill reverts, attachments and unusable drafts. */
function PopupExtras({ control }: { control: PopupControl }) {
  const { session, t, primitives, attachments, files, accepted, sent } =
    control;
  const B = primitives.button;
  const snapshot = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  const removalReason = useId();
  const removalBlocked = control.pending();
  const input = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const reverts = useRef<HTMLDivElement>(null);
  // "Generating" once the host accepted this popup's request.
  const said = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (accepted && accepted !== said.current)
      control.say(t("form.generating"));
    said.current = accepted;
  }, [accepted, control, t]);
  // "Draft ready" once, when this popup's own request was filled.
  const pendingWas = useRef(snapshot.pending);
  useLayoutEffect(() => {
    const ended = pendingWas.current && !snapshot.pending;
    pendingWas.current = snapshot.pending;
    if (!ended || !sent) return;
    const applied = snapshot.fills?.some((fill) => fill.id === sent);
    const choice = Object.values(snapshot.fields).filter(
      (draft) => draft.replacement?.fill === sent,
    ).length;
    if (applied || choice)
      control.say(t("form.ready", { choice, invalid: invalidCount(snapshot) }));
  }, [snapshot, sent, control, t]);
  // A removed row hands focus to the row now at its place, else the one
  // before it, else the picker (attachments) or the Message field (reverts).
  const at = useRef(0);
  const near = (box: Element | null | undefined) => {
    const buttons = box?.querySelectorAll("button") ?? [];
    return [buttons[at.current], buttons[at.current - 1]];
  };
  const index = (event: { target: EventTarget; currentTarget: Element }) => {
    at.current = [...event.currentTarget.querySelectorAll("button")].indexOf(
      event.target as HTMLButtonElement,
    );
  };
  const recordList = useHandoff(() => [
    ...near(list.current),
    picker.current?.querySelector("button"),
    control.messageField(),
  ]);
  const recordRevert = useHandoff(() => [
    ...near(reverts.current),
    control.messageField(),
  ]);
  const recordAlert = useHandoff(() => [control.messageField()]);
  const labels = (fields: readonly string[]) =>
    fields.map((name) => snapshot.fields[name]?.label ?? name).join(", ");
  const remove = (file: Attachment) => {
    const scope = control.scope();
    if (scope === undefined) return;
    if (control.pending()) return control.say(t("form.revertWait"));
    if (!control.claim()) return control.say(t("form.busy"));
    control.setRows(control.rows().filter((kept) => kept !== file));
    void Promise.resolve()
      .then(() => file.port.remove(file.reference))
      .then(
        () => {
          if (scope !== control.scope()) return;
          control.release();
        },
        () => {
          if (scope !== control.scope()) return;
          control.release();
          control.say(t("form.removeFailed", { name: file.name }));
        },
      );
  };
  return (
    <>
      <p role="status" className="wp-form-status" data-wp-owned="">
        {control.status}
      </p>
      <div onFocus={recordAlert} data-wp-owned="">
        {control.unusable && control.unusable === sent ? (
          <p role="alert" data-wp-owned="">
            {t("form.unusable")}{" "}
            <Guarded B={B} reason={control.blocked} onPress={control.generate}>
              {t("chat.retry")}
            </Guarded>
          </p>
        ) : null}
      </div>
      <div
        ref={reverts}
        onFocus={(event) => {
          index(event);
          recordRevert(event);
        }}
        data-wp-owned=""
      >
        {(snapshot.fills ?? []).map((fill) => (
          <Guarded
            key={fill.id}
            B={B}
            reason={snapshot.pending ? t("form.revertWait") : undefined}
            onPress={() => {
              if (session.revert(fill.id)) control.say(t("form.reverted"));
            }}
          >
            {t("form.revert", { fields: labels(fill.fields) })}
          </Guarded>
        ))}
      </div>
      {attachments ? (
        <>
          <input
            ref={input}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(event) => {
              const chosen = [...(event.target.files ?? [])];
              event.target.value = "";
              void upload(control, chosen);
            }}
            data-wp-owned=""
          />
          <div ref={picker} data-wp-owned="">
            <B onPress={() => input.current?.click()}>{t("form.attach")}</B>
          </div>
        </>
      ) : null}
      {files.length ? (
        <>
          {removalBlocked ? (
            <span id={removalReason} className="wp-sr-only" data-wp-owned="">
              {t("form.revertWait")}
            </span>
          ) : null}
          <ul
            ref={list}
            onFocus={(event) => {
              index(event);
              recordList(event);
            }}
            className="wp-attachments"
            data-wp-owned=""
          >
            {files.map((file) => (
              <li key={file.reference} data-wp-owned="">
                <span data-wp-owned="">{file.name}</span>
                <B
                  aria-disabled={removalBlocked || undefined}
                  aria-describedby={removalBlocked ? removalReason : undefined}
                  onPress={() => remove(file)}
                >
                  {t("form.remove", { name: file.name })}
                </B>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}
interface RetryRecord {
  request: ReturnType<FormSession["begin"]>;
  session: FormSession;
  period: Period;
  visit: string;
  creationKey?: string;
  creationAttempt?: ChildCreationAttempt;
  failed?: boolean;
  busy?: boolean;
}
interface GenerationFeedback {
  sending: boolean;
  problem: Period | boolean;
  status: string;
  sent?: string;
  accepted?: string;
  unusable?: string;
}
function createPopupWork() {
  let state: GenerationFeedback = {
    sending: false,
    problem: false,
    status: "",
  };
  const listeners = new Set<() => void>();
  return {
    retry: { current: undefined as RetryRecord | undefined },
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set<K extends keyof GenerationFeedback>(key: K) {
      return (
        value:
          | GenerationFeedback[K]
          | ((previous: GenerationFeedback[K]) => GenerationFeedback[K]),
      ) => {
        state = {
          ...state,
          [key]: typeof value === "function" ? value(state[key]) : value,
        };
        for (const listener of listeners) listener();
      };
    },
  };
}
export type PopupWork = ReturnType<typeof createPopupWork>;
export interface PopupBodyProps {
  generation: PopupGeneration;
  session: FormSession;
  open: boolean;
  field?: string;
  source?: ConversationSource;
  attachments?: PrivateAttachmentPort;
  material: PopupMaterial;
  values: ReturnType<PopupMaterial["getSnapshot"]>;
  retire: MutableRefObject<(() => void) | undefined>;
  scope: MutableRefObject<number>;
  upload: MutableRefObject<((files: File[]) => void) | undefined>;
  messageField(): Element | null;
}
/** What the popup does once its extras have loaded: generation and more. */
export function PopupBody({
  generation,
  session,
  open,
  field,
  source,
  attachments,
  material,
  values,
  retire,
  scope,
  upload: bindUpload,
  messageField,
}: PopupBodyProps) {
  const { client, format: t, primitives, period } = context();
  const state = useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getSnapshot,
  );
  const snapshot = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  const { pending } = snapshot;
  const revision = values.revision;
  const files = values.files;
  // A failed send's Retry, once gone, hands focus to the Message field.
  const recordMessage = useHandoff(() => [messageField()]);
  const [busy, setBusy] = useState(false);
  const work = (generation.work ??= createPopupWork());
  const { sending, problem, status, sent, accepted, unusable } =
    useSyncExternalStore(work.subscribe, work.getSnapshot, work.getSnapshot);
  const setSending = work.set("sending");
  const setProblem = work.set("problem");
  const setStatus = work.set("status");
  const setSent = work.set("sent");
  const setAccepted = work.set("accepted");
  const setUnusable = work.set("unusable");
  const saying = useRef<{ token: number; visit: string }>(undefined);
  const say = (text: string) => {
    saying.current = undefined;
    setStatus(text);
  };
  const active = useRef(false);
  const attachmentActive = useRef(false);
  const creation = creationsFor(client);
  const origin = useRef<ChildCreationAttempt | undefined>(undefined);
  const retry = work.retry;
  // A conversation visit: leaving and coming back, or selecting the open
  // conversation again, is another one. A client that publishes no
  // `pendingRestoration` has no visit count, so only a change of
  // conversation is seen.
  const visitKey = (conversationId: string, visit: number | undefined) =>
    `${conversationId}\n${visit ?? 0}`;
  const visitOf = (at = client.getSnapshot()) =>
    visitKey(at.conversationId, at.pendingRestoration?.visit);
  // Whether a request is the session's pending one. A session that does not
  // publish `request` counts any pending request.
  const isCurrent = (id: string, at = session.getSnapshot()) =>
    at.request === undefined ? at.pending : at.request === id;
  // A failed send's record still belongs to this visit. A replaced client
  // has cleared it, with the rest of the popup's work.
  const belongsHere = (record: RetryRecord, at = client.getSnapshot()) =>
    record.visit === visitOf(at);
  // Its Retry may run now: failed, not already resending, still here, and
  // its request still the pending one.
  const retryable = (
    record: RetryRecord | undefined,
    at = client.getSnapshot(),
    sessionAt = session.getSnapshot(),
  ): boolean =>
    !!record?.failed &&
    !record.busy &&
    belongsHere(record, at) &&
    isCurrent(record.request.requestId, sessionAt);
  const previousWork = useRef({ work, period });
  useLayoutEffect(() => {
    const previous = previousWork.current;
    previousWork.current = { work, period };
    if (previous.work === work) return;
    const record = previous.work.retry.current;
    const interrupted =
      record &&
      isCurrent(record.request.requestId, record.session.getSnapshot());
    if (interrupted) {
      if (previous.period !== period)
        record.session.failRequest(record.request.requestId);
      else record.session.cancel();
    }
    previous.work.retry.current = undefined;
    const problem = previous.work.getSnapshot().problem;
    if (interrupted || problem)
      setProblem(
        previous.period !== period ? !!interrupted && period : problem,
      );
  }, [work, period]);
  useLayoutEffect(() => {
    const reset = () => {
      const record = retry.current;
      const interrupted =
        record &&
        isCurrent(record.request.requestId, record.session.getSnapshot());
      if (interrupted) record.session.failRequest(record.request.requestId);
      retry.current = undefined;
      origin.current = undefined;
      active.current = false;
      attachmentActive.current = false;
      say("");
      setBusy(false);
      setSending(false);
      setProblem((said) =>
        interrupted
          ? record.period !== period && period
          : said === period && said,
      );
      setSent(undefined);
      setAccepted(undefined);
      setUnusable(undefined);
    };
    retire.current = reset;
    return () => {
      if (retire.current === reset) retire.current = undefined;
      // Only this period's alert: at a replacement the next one is kept.
      setProblem((said) => said !== period && said);
    };
  }, [retire, period, open, session, state.conversationId, work]);
  const serial = useRef(0);
  const prefix = useId();
  const reason = useId();
  const nextId = () => `${state.conversationId}:${prefix}:${++serial.current}`;
  const Button = primitives.button;
  useEffect(() => {
    if (!retry.current) {
      active.current = false;
      attachmentActive.current = false;
      setBusy(false);
      setSending(false);
      if (saying.current) say("");
    }
  }, [open, session, field]);
  // A failed send waiting for Retry belongs to its visit: once that is
  // gone, its Retry is gone and its request ends (its failure was already
  // said). A Retry under way is judged by its own send.
  // Only the visit decides here: a record whose request another `begin`
  // replaced is not this effect's to end.
  useEffect(() => {
    // A send whose visit is gone is no longer said to be under way, even
    // if its reply never settles.
    const said = saying.current;
    if (said && said.visit !== visitOf()) {
      say("");
    }
    const record = retry.current;
    if (record?.failed && !record.busy && !belongsHere(record)) {
      retry.current = undefined;
      if (isCurrent(record.request.requestId))
        session.failRequest(record.request.requestId);
    }
    // `sending` for a send that settles after the visit changed.
  }, [state.pendingRestoration?.visit, state.conversationId, sending]);
  useEffect(() => {
    if (generation.attachment && state.conversation?.mode === "form-fill")
      for (const message of state.conversation.messages)
        for (const block of message.blocks)
          if (block.type === "form.fill") {
            const id = (block.body as { requestId?: unknown } | undefined)
              ?.requestId;
            // A draft for this popup's pending request that cannot be used
            // ends that request.
            if (
              !session.receive(block.body) &&
              id === retry.current?.request.requestId &&
              session.getSnapshot().pending
            ) {
              session.failRequest(id as string);
              retry.current = undefined;
              setUnusable(id as string);
            }
          }
  }, [state.conversation, session, generation]);
  const generate = async (retryFailed = retryable(retry.current)) => {
    if (
      active.current ||
      attachmentActive.current ||
      !open ||
      (!retryFailed && !canGenerate())
    )
      return;
    if (!material.admits(revision)) return;
    const record = retryFailed ? retry.current : undefined;
    if (retryFailed && !retryable(record)) return;
    // Marked only once the press is taken; cleared on every way out.
    if (record) record.busy = true;
    active.current = true;
    setSending(true);
    setProblem(false);
    setUnusable(undefined);
    const token = scope.current;
    let creationKey: string | undefined;
    let creationAttempt: ChildCreationAttempt | undefined;
    // The visit this operation belongs to, and its own request once begun.
    let expected = record?.visit ?? "";
    let own = record?.request.requestId;
    let sendInFlight = !!record;
    const owns = () =>
      generation.current &&
      (token === scope.current ||
        (own !== undefined && retry.current?.request.requestId === own));
    // Stops the operation unless it still owns the popup: an older scope's
    // operation stops and touches nothing; one whose visit is gone is
    // voided: its Retry goes, its own request ends, and a send it had under
    // way is said to have failed. True when the caller must return.
    const stopUnlessOwned = (want = expected) => {
      if (!owns() || !material.current(revision)) return true;
      if (visitOf() === want) return false;
      retry.current = undefined;
      if (own !== undefined && isCurrent(own)) session.failRequest(own);
      if (sendInFlight) setProblem(true);
      return true;
    };
    try {
      await client.ready;
      if (!record) expected = visitOf();
      if (stopUnlessOwned()) return;
      const current = client.getSnapshot();
      const visit = current.pendingRestoration?.visit;
      const matches = (attempt: ChildCreationAttempt) =>
        attempt.field === field &&
        attempt.conversationId === current.conversationId;
      const cached = field
        ? ([...creation.values()].find(matches) ??
          (origin.current && matches(origin.current)
            ? origin.current
            : undefined))
        : undefined;
      const subject = current.conversation?.subject ?? cached?.subject;
      if (
        !supportsFormFill(current.protocol) ||
        !current.capabilities.includes("form-fill") ||
        (current.conversation
          ? current.conversation.mode !== "form-fill"
          : !cached) ||
        !subject
      )
        throw new Error();
      if (token !== scope.current) return;
      if (retryFailed) {
        creationAttempt = record?.creationAttempt;
        if (creationAttempt) {
          creationAttempt.busy++;
          pruneCreations(creation);
        }
      }
      if (field && !retryFailed) {
        if (!source) throw new Error();
        const parent =
          current.conversation?.parentConversationId ??
          cached?.parent ??
          current.conversationId;
        const key = JSON.stringify([parent, field]);
        creationKey = key;
        if (!creation.has(key)) {
          creation.set(key, {
            id: nextId(),
            parent,
            field,
            subject,
            busy: 0,
          });
        }
        const attempt = creation.get(key)!;
        creationAttempt = attempt;
        attempt.busy++;
        pruneCreations(creation);
        if (!attempt.conversationId) {
          const child = await source.create({
            protocol: current.protocol,
            title: field,
            mode: "form-fill",
            subject,
            parentConversationId: parent,
            field,
            clientCreationId: attempt.id,
          });
          if (
            child.mode !== "form-fill" ||
            child.parentConversationId !== parent ||
            child.subject?.key !== subject.key
          )
            throw new Error();
          attempt.conversationId = child.id;
        }
        if (stopUnlessOwned()) return;
        origin.current = attempt;
        const snapshot = client.getSnapshot();
        const already =
          snapshot.conversationId === attempt.conversationId &&
          snapshot.conversation?.id === attempt.conversationId &&
          snapshot.status === "open" &&
          !snapshot.conversationUnavailable &&
          snapshot.problem?.id !== "conversation-read";
        const finishSwitch = already
          ? undefined
          : material.switchTo(
              attempt.conversationId!,
              () =>
                token === scope.current &&
                (visitOf() === visitKey(attempt.conversationId!, visit) ||
                  visitOf() ===
                    visitKey(
                      attempt.conversationId!,
                      visit === undefined ? undefined : visit + 1,
                    )),
            );
        const selected = already
          ? {
              kind: "loaded" as const,
              conversationId: attempt.conversationId,
              conversation: snapshot.conversation!,
            }
          : await client.switchConversation(attempt.conversationId);
        const child =
          selected?.kind === "loaded" ? selected.conversation : undefined;
        const wrong =
          child &&
          (child.parentConversationId !== attempt.parent ||
            child.field !== attempt.field);
        const valid =
          child?.mode === "form-fill" &&
          selected.conversationId === attempt.conversationId &&
          child.id === attempt.conversationId &&
          child.subject?.key === attempt.subject.key &&
          !wrong;
        if (
          (wrong ||
            (selected?.kind === "missing" &&
              selected.conversationId === attempt.conversationId)) &&
          creation.get(key) === attempt
        )
          creation.delete(key);
        finishSwitch?.(!valid);
        if (
          already &&
          !valid &&
          token === scope.current &&
          material.current(revision)
        )
          material.invalidate(revision);
        // Its own switch is the next visit, on the child; any other
        // selection meanwhile voids it.
        if (!already) {
          if (
            stopUnlessOwned(
              visitKey(
                attempt.conversationId,
                visit === undefined ? undefined : visit + 1,
              ),
            )
          )
            return;
          expected = visitOf();
        } else if (stopUnlessOwned()) return;
        if (!valid) throw new Error();
      }
      if (token !== scope.current) return;
      if (!material.admits(revision)) return;
      const currentMaterial = material.getSnapshot();
      const attempt: RetryRecord =
        record ??
        (retry.current = {
          request: session.begin({
            text: currentMaterial.text,
            field: field ?? client.getSnapshot().conversation?.field,
            references: currentMaterial.references
              .split(/\r?\n/)
              .filter(Boolean),
            attachments: currentMaterial.files.map((file) => file.reference),
          }),
          session,
          visit: expected,
          period,
          creationKey,
          creationAttempt,
        });
      const request = attempt.request;
      own = request.requestId;
      sendInFlight = true;
      attempt.failed = false;
      setSent(own);
      // Said only once the reply goes out. It ends with "Generating", the
      // failure alert, or an empty status when the scope, visit or client
      // changes before the reply settles.
      say(t("chat.sending"));
      saying.current = { token, visit: expected };
      // A rejected reply is a reply not accepted: the host may hold it, so
      // it is retried with the same identity, or voided with its visit.
      let delivered: boolean;
      try {
        delivered = await client.reply({
          kind: "form-fill",
          clientReplyId: own,
          request,
        });
      } catch {
        delivered = false;
      }
      if (stopUnlessOwned()) return;
      attempt.failed = !delivered;
      if (attempt.failed) throw new Error();
      setAccepted(own);
      if (
        attempt.creationKey &&
        creation.get(attempt.creationKey) === attempt.creationAttempt
      )
        creation.delete(attempt.creationKey);
    } catch {
      if (owns()) setProblem(true);
    } finally {
      if (record) record.busy = false;
      if (saying.current?.token === token) {
        say("");
      }
      if (creationAttempt) {
        creationAttempt.busy--;
        pruneCreations(creation);
      }
      if (owns()) {
        active.current = false;
        setSending(false);
      }
    }
  };
  // One guard for every send: each entry must be a value, and no upload
  // is running. A guarded send stays focusable and says why.
  const blocked = Object.values(snapshot.fields).some(
    (draft) => draft.localInvalid,
  )
    ? t("form.fixFirst")
    : busy
      ? t("form.busy")
      : undefined;
  const canGenerate = () =>
    !blocked &&
    (!control.pending() || retryable(retry.current)) &&
    client.getSnapshot().capabilities.includes("form-fill");
  const generateReason =
    blocked ?? (sending || pending ? t("form.revertWait") : undefined);
  const control: PopupControl = {
    session,
    t,
    primitives,
    attachments,
    files,
    rows: () => material.getSnapshot().files,
    setRows: (rows) => material.files(rows, revision),
    pending: () => active.current || session.getSnapshot().pending,
    claim: () => {
      if (attachmentActive.current) return false;
      attachmentActive.current = true;
      setBusy(true);
      return true;
    },
    release: () => {
      attachmentActive.current = false;
      setBusy(false);
    },
    scope: () =>
      retire.current && material.current(revision) ? scope.current : undefined,
    admits: () => open && material.admits(revision),
    accepted: accepted && isCurrent(accepted, snapshot) ? accepted : undefined,
    sent,
    generate: () => {
      void generate();
    },
    say,
    status,
    unusable,
    blocked: generateReason,
    messageField,
  };
  // The popup's paste, drop and picker upload through here.
  bindUpload.current = (chosen) => void upload(control, chosen);
  useEffect(() => () => (bindUpload.current = undefined), [bindUpload]);
  return (
    <>
      <PopupExtras control={control} />
      {pending && <p data-wp-owned="">{t("form.closeHint")}</p>}
      {problem && (
        <p role="alert" data-wp-owned="">
          {t("chat.failure")}
        </p>
      )}
      {retryable(retry.current, state, snapshot) ? (
        <span onFocus={recordMessage} data-wp-owned="">
          <Button
            aria-disabled={blocked ? true : undefined}
            aria-describedby={blocked ? reason : undefined}
            onPress={() => {
              if (!blocked) void generate(true);
            }}
          >
            {t("chat.retry")}
          </Button>
        </span>
      ) : null}
      <Button
        aria-disabled={!canGenerate() ? true : undefined}
        aria-describedby={generateReason ? reason : undefined}
        onPress={control.generate}
      >
        {t("form.generate")}
      </Button>
      {generateReason ? (
        <span id={reason} data-wp-owned="">
          {generateReason}
        </span>
      ) : null}
    </>
  );
}
