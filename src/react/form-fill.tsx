import { ModalDrawer, usePopupFocus } from "./chat-focus";
import {
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { ConversationSource, FormSession } from "../core/form-fill";
import { ChunkFailure } from "./ui-parts";
import { context, useColorScheme } from "./provider-context";
import { type Slots } from "./ui";
import { lazyChunk, notLoaded, useChunk } from "./chunks";
import { FieldAdornment } from "./field-adornment";
import { NumberInput } from "./number-input";
import { createPopupMaterial } from "./form-material";
import { usePopupGeneration } from "./form-generation";
import { deepActiveElement, FOCUSABLE, moveFocus, useHandoff } from "./focus";
// Suggestions, fill reverts, the popup's status and attachments: loaded
// with the first form, tried again by a Retry after a failure. The fields
// and the popup work without them.
const extrasChunk = lazyChunk(() => import("./form-extras"));
function useExtras() {
  const load = useChunk(extrasChunk);
  useEffect(() => extrasChunk.request(), []);
  return load;
}
const asNumber = (text: string) => {
  const value = text.trim() === "" ? NaN : Number(text);
  return Number.isFinite(value) ? value : undefined;
};
/** Private image storage; reference lifetimes follow docs/form-fill-protocol.md (React and skins). */
export interface PrivateAttachmentPort {
  upload(file: File): Promise<string>;
  remove(reference: string): Promise<void>;
}
export function useFormFill(session: FormSession) {
  return useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
}
export interface FormFillFieldsProps {
  session: FormSession;
  onRegenerate(field: string): void;
  slots?: Slots;
  renderField?: (props: {
    name: string;
    label: string;
    value: unknown;
    onChange(value: unknown): void;
    invalid: boolean;
    describedBy: string;
  }) => ReactNode;
}
const EDITABLE =
  'input:not([type="hidden"]), textarea, select, [contenteditable]:not([contenteditable="false"])';
export function FormFillFields({
  session,
  onRegenerate,
  slots,
  renderField,
}: FormFillFieldsProps) {
  const snapshot = useFormFill(session);
  const { fields, pending } = snapshot;
  const { format: t, primitives } = context();
  const prefix = useId();
  const extras = useExtras();
  const X = extras.status === "ready" ? extras.module : undefined;
  const Input = primitives.input,
    Check = primitives.checkbox!;
  // An entry that is not a value yet holds every send back.
  const unfinished = Object.values(fields).some((draft) => draft.localInvalid);
  const [said, say] = useState({ text: "", n: 0 });
  const wrappers = useRef(new Map<string, HTMLElement | null>());
  const areas = useRef(new Map<string, HTMLElement | null>());
  // Focus that leaves with a field's control or suggestion goes where
  // the user can type, then to a field's own control, the same field
  // first; a form with no such control focuses a field's wrapper.
  const lastField = useRef("");
  const order = () => [
    lastField.current,
    ...Object.keys(fields).filter((name) => name !== lastField.current),
  ];
  const handoff = useHandoff(
    () =>
      order().flatMap((name) => {
        const area = areas.current.get(name);
        return area
          ? [
              ...area.querySelectorAll(EDITABLE),
              ...area.querySelectorAll(FOCUSABLE),
            ]
          : [];
      }),
    (removed) =>
      order().some((name) => {
        const wrapper = wrappers.current.get(name);
        if (!wrapper) return false;
        // Focusable and named as its field only while it holds focus.
        const fallback = { tabindex: "-1", role: "group" };
        const restore = () => {
          for (const key of [...Object.keys(fallback), "aria-label"])
            wrapper.removeAttribute(key);
        };
        for (const [key, value] of Object.entries(fallback))
          wrapper.setAttribute(key, value);
        wrapper.setAttribute("aria-label", fields[name]!.label || name);
        // The window losing focus fires focusout while focus stays here.
        const leave = () => {
          if (deepActiveElement(wrapper.ownerDocument) === wrapper)
            wrapper.addEventListener("focusout", leave, { once: true });
          else restore();
        };
        if (moveFocus(wrapper, { root: wrapper, owner: "", removed })) {
          wrapper.addEventListener("focusout", leave, { once: true });
          return true;
        }
        restore();
        return false;
      }),
  );
  const record = (name: string) => (event: { target: EventTarget }) => {
    lastField.current = name;
    handoff(event);
  };
  return (
    <>
      {Object.entries(fields).map(([name, draft], index) => {
        const description = `${prefix}-${index}`;
        const invalid =
          draft.validation?.status === "invalid" || !!draft.localInvalid;
        const value = draft.value;
        const common = {
          label: draft.label,
          invalid,
          describedBy: description,
        };
        return (
          <FieldAdornment
            key={name}
            reason={
              !X
                ? t(
                    extras.status === "failed"
                      ? "form.toolsFailed"
                      : "form.toolsLoading",
                  )
                : unfinished
                  ? t("form.fixFirst")
                  : pending
                    ? t("form.revertWait")
                    : undefined
            }
            label={t("form.regenerate", { field: draft.label })}
            slots={slots}
            onRegenerate={() => onRegenerate(name)}
            wrapper={(element) => wrappers.current.set(name, element)}
          >
            <div
              className="wp-field-control"
              ref={(element) => void areas.current.set(name, element)}
              onFocus={record(name)}
              data-wp-owned=""
            >
              {renderField ? (
                renderField({
                  name,
                  label: draft.label,
                  value,
                  onChange: (next) => session.edit(name, next),
                  invalid,
                  describedBy: description,
                })
              ) : typeof value === "string" ? (
                <Input
                  {...common}
                  value={value}
                  onChange={(next) => session.edit(name, next)}
                />
              ) : typeof value === "number" ? (
                <NumberInput
                  {...common}
                  as={Input}
                  owner={session}
                  value={draft.localText ?? String(value)}
                  onChange={(text, details) => {
                    const next = details?.badInput ? undefined : asNumber(text);
                    if (next === undefined) session.markEdited(name, text);
                    else session.edit(name, next);
                  }}
                />
              ) : typeof value === "boolean" ? (
                <Check
                  {...common}
                  checked={value}
                  onChange={(next) => session.edit(name, next)}
                />
              ) : (
                <div data-wp-owned="">
                  {draft.label}:{" "}
                  {X ? <X.Value value={value} t={t} /> : JSON.stringify(value)}{" "}
                  {t("form.editInForm")}
                </div>
              )}
            </div>
            <div
              id={description}
              className={invalid ? "wp-invalid" : undefined}
              data-wp-owned=""
            >
              {invalid ? (
                <strong data-wp-owned="">{t("form.invalid")}</strong>
              ) : null}
              {draft.localInvalid ? (
                <p data-wp-owned="">{t("form.number")}</p>
              ) : null}
              {draft.validation?.messages.map((message, i) => (
                <p key={i} data-wp-owned="">
                  {message}
                </p>
              ))}
              {draft.validation?.guidance && (
                <p data-wp-owned="">{draft.validation.guidance}</p>
              )}
            </div>
            <div onFocus={record(name)} data-wp-owned="">
              {draft.replacement && X ? (
                <X.Suggestion
                  name={name}
                  draft={draft}
                  session={session}
                  t={t}
                  primitives={primitives}
                  onReplace={() =>
                    say((old) => ({
                      text: X.attentionText(session.getSnapshot(), t),
                      n: old.n + 1,
                    }))
                  }
                />
              ) : null}
            </div>
          </FieldAdornment>
        );
      })}
      {X ? <X.FieldsStatus {...said} /> : null}
    </>
  );
}
export interface FormFillPopupProps {
  /** Stable identity within the provider for concurrent popups sharing a session. */
  instanceKey?: string;
  session: FormSession;
  open: boolean;
  onClose(): void;
  field?: string;
  source?: ConversationSource;
  attachments?: PrivateAttachmentPort;
}
export function FormFillPopup({
  instanceKey,
  session,
  open,
  onClose,
  field,
  source,
  attachments,
}: FormFillPopupProps) {
  const { client, format: t, primitives } = context();
  const [notice, setNotice] = useState("");
  const extras = useExtras();
  const X = extras.status === "ready" ? extras.module : undefined;
  const body = useRef<HTMLDivElement>(null);
  // The popup's scope: closing it or changing what it fills retires work
  // started before.
  const scope = useRef(0);
  const retire = useRef<(() => void) | undefined>(undefined);
  const bound = useRef(false);
  const [material] = useState(() =>
    createPopupMaterial(() => {
      if (bound.current) {
        retire.current?.();
        scope.current++;
        setNotice("");
      }
    }),
  );
  const values = useSyncExternalStore(
    material.subscribe,
    material.getSnapshot,
    material.getSnapshot,
  );
  useLayoutEffect(() => {
    material.bind(session, client);
    bound.current = true;
    return client.subscribe(material.check);
  }, [client, material, session]);
  // Uploads, once the extras have loaded.
  const upload = useRef<((files: File[]) => void) | undefined>(undefined);
  const Button = primitives.button,
    Drawer = primitives.drawer,
    Textarea = primitives.textarea;
  const popupFocus = usePopupFocus();
  const reason = useId();
  const generation = usePopupGeneration(session, open, field, instanceKey);
  useLayoutEffect(() => {
    scope.current++;
    return () => {
      scope.current++;
    };
  }, [open, session, field]);
  const close = () => {
    scope.current++;
    session.cancel();
    onClose();
  };
  // Images by paste, drop or picker; never into the page.
  const images = (files: readonly File[]) => {
    if (!files.some((file) => file.type.startsWith("image/"))) return false;
    if (upload.current) upload.current([...files]);
    else setNotice(t(attachments ? "form.imagesNow" : "form.imagesHere"));
    return true;
  };
  // The extras' Retry, once gone, hands focus to the Message field.
  const handoff = useHandoff(() => [body.current?.querySelector("textarea")]);
  const colorScheme = useColorScheme();
  return (
    <ModalDrawer
      as={Drawer}
      open={open}
      label={t("form.title")}
      onClose={close}
      closeLabel={t("chat.close")}
      {...popupFocus}
    >
      <div
        ref={body}
        style={{ colorScheme }}
        onPasteCapture={(e) => {
          // The image goes to the attachments; otherwise the text is still
          // pasted.
          if (
            images(Array.from(e.clipboardData.files)) &&
            attachments &&
            upload.current
          )
            e.preventDefault();
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          const dropped = Array.from(e.dataTransfer.files);
          if (!images(dropped)) upload.current?.(dropped);
        }}
        data-wp-owned=""
      >
        <p data-wp-owned="">{t("chat.message")}</p>
        <Textarea
          label={t("chat.message")}
          value={values.text}
          onChange={(value) => material.text(value, values.revision)}
        />
        <p data-wp-owned="">{t("form.references")}</p>
        <Textarea
          label={t("form.references")}
          value={values.references}
          onChange={(value) => material.references(value, values.revision)}
        />
      </div>
      {/* One status: the extras' own once they have loaded. */}
      {X ? null : (
        <p role="status" data-wp-owned="">
          {notice}
        </p>
      )}
      {X ? (
        <X.PopupBody
          generation={generation}
          session={session}
          open={open}
          field={field}
          source={source}
          attachments={attachments}
          material={material}
          values={values}
          retire={retire}
          scope={scope}
          upload={upload}
          messageField={() => body.current?.querySelector("textarea") ?? null}
        />
      ) : (
        <>
          {notLoaded(extras) ? (
            <ChunkFailure chunk={extrasChunk} onFocus={handoff} />
          ) : null}
          <span onFocus={handoff} data-wp-owned="">
            <Button aria-disabled aria-describedby={reason}>
              {t("form.generate")}
            </Button>
          </span>
          <span id={reason} data-wp-owned="">
            {t(
              extras.status === "failed"
                ? "form.toolsFailed"
                : "form.toolsLoading",
            )}
          </span>
        </>
      )}
    </ModalDrawer>
  );
}
