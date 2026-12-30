import { DIALOG_SELECTOR } from "./dialog-selectors";
// The saved requests' panel and parameter drawer: a lazy chunk, loaded
// when the chat shows its flow tabs.
import { useEffect, useId, useRef, useState } from "react";
import type { FlowSummary, WaypointClient } from "../core/client";
import type { Flow, FlowParameter } from "../protocol/generated";
import { ModalDrawer, useDrawerFocus, useRetiredOnSwitch } from "./chat-focus";
import { useHandoff } from "./focus";
import { Submit } from "./submit";
import { NumberInput } from "./number-input";
import { blockEnglish, blockSimplifiedChinese } from "./block-messages";
import { addMessages } from "./i18n";
import { context } from "./provider-context";
import { LoadFailure } from "./ui-parts";
import { isReplaced, useOwnedState, useWaypointSnapshot } from "./headless";
// The form words (required, Run) are the blocks' own.
addMessages(blockEnglish, blockSimplifiedChinese);

export interface FlowPanelProps {
  id: string;
  labelledBy: string;
  flows?: readonly FlowSummary[];
  // Every tab's lists, whose reload forgets a document no drawer shows.
  all: unknown;
  // A list asked for again after a failure is `retrying`.
  list: "loading" | "failed" | "retrying" | "done";
  onRetryList(): void;
  // Runs a flow under the chat's own focus rules for a run; `reviewed` is
  // the document the user ran, when there is one.
  onRunFlow(
    id: string,
    values?: Record<string, unknown>,
    reviewed?: Flow,
  ): void;
  // A Retry refused because the document changed: the drawer opens again
  // for that flow with the values kept (a new token each time).
  reconfirm?: { id: string; values: Record<string, unknown>; token: object };
  // Called once the drawer opened for `reconfirm`, so a panel that mounts
  // again never reopens it.
  onReconfirmed?(): void;
}
// The drawer remembers the client that opened it: a replaced client owns
// none of its document.
interface Drawer {
  flow: FlowSummary;
  client: WaypointClient;
  initial?: Record<string, unknown>;
  changed?: boolean;
  // Each refusal's drawer is a new one, even over an open drawer for the
  // same flow.
  opened?: number;
}
/**
 * One tab's saved requests, with their state when there are none, their
 * favourite toggles and the parameter drawer a row opens.
 */
export function FlowPanel({
  id,
  labelledBy,
  flows,
  all,
  list,
  onRetryList,
  onRunFlow,
  reconfirm,
  onReconfirmed,
}: FlowPanelProps) {
  const { client, format: t, primitives, period } = context();
  const { conversationUnavailable } = useWaypointSnapshot();
  const B = primitives.button;
  const panel = useRef<HTMLDivElement>(null);
  // The flow whose parameter drawer is open (opened by the press on its
  // row), the favourite writes in flight, and the last write that failed.
  const [drawer, setDrawer] = useOwnedState<Drawer>(period);
  const [favouriting, setFavouriting] = useOwnedState<ReadonlySet<string>>(
    period,
    new Set(),
  );
  const [failed, setFailed] = useOwnedState<{ id: string; value: boolean }>(
    period,
  );
  const prepared = useRef(false);
  const reopened = useRef(0);
  const favourite = (flowId: string, value: boolean) => {
    if (favouriting.has(flowId)) return;
    setFavouriting((old) => new Set(old).add(flowId));
    // A Retry of this write stays, busy, until the write settles.
    setFailed((old) => (old?.id === flowId ? old : undefined));
    // The pressed state is the source's: it changes when the list says so.
    client
      .setFavourite(flowId, value)
      .then(
        () => setFailed((old) => (old?.id === flowId ? undefined : old)),
        () => setFailed({ id: flowId, value }),
      )
      .finally(() =>
        setFavouriting((old) => {
          const next = new Set(old);
          next.delete(flowId);
          return next;
        }),
      );
  };
  // A list reload forgets a prepared document no drawer shows.
  const shown = useRef(all);
  useEffect(() => {
    if (shown.current === all) return;
    shown.current = all;
    if (!drawer && prepared.current) {
      prepared.current = false;
      void client.prepareFlow();
    }
  }, [all, drawer, client]);
  useEffect(
    () => () => {
      if (!drawer || !isReplaced(period)) return;
      prepared.current = false;
      void drawer.client.prepareFlow();
    },
    [drawer],
  );
  useEffect(() => {
    if (!reconfirm) return;
    const flow = Object.values(
      (all ?? {}) as Partial<Record<string, readonly FlowSummary[]>>,
    )
      .flatMap((rows) => rows ?? [])
      .find((row) => row.id === reconfirm.id) ?? {
      id: reconfirm.id,
      title: reconfirm.id,
    };
    prepared.current = true;
    setDrawer({
      flow,
      client,
      initial: reconfirm.values,
      changed: true,
      opened: ++reopened.current,
    });
    // Each refusal opens it once.
    onReconfirmed?.();
  }, [reconfirm]);
  // The row a removed control was in: focus goes to the row now there,
  // else the one before it, else the panel.
  const row = useRef(0);
  const handoff = useHandoff(() => {
    const rows = panel.current?.querySelectorAll("li") ?? [];
    return [
      rows[row.current]?.querySelector("button"),
      rows[row.current - 1]?.querySelector("button"),
      panel.current,
    ];
  });
  const favouriteId = useRef<string | undefined>(undefined);
  const unavailableReasonId = useId();
  const favouriteHandoff = useHandoff(() => [
    [...(panel.current?.querySelectorAll("li[data-flow]") ?? [])]
      .find(
        (element) => element.getAttribute("data-flow") === favouriteId.current,
      )
      ?.querySelector("button"),
    panel.current,
  ]);
  const empty = !flows?.length;
  return (
    <div
      ref={panel}
      id={id}
      role="tabpanel"
      aria-labelledby={labelledBy}
      tabIndex={empty ? 0 : -1}
      onFocus={(event) => {
        // The drawer's own controls are its own: its way back is the row.
        if ((event.target as Element).closest(DIALOG_SELECTOR)) return;
        // The favourite failure's Retry hands focus on by its own rule; the
        // list's Retry is one of the panel's.
        if ((event.target as Element).closest("[data-favourite-failure]"))
          return;
        const item = (event.target as Element).closest("li");
        row.current = item
          ? [...(item.parentElement?.children ?? [])].indexOf(item)
          : 0;
        handoff(event);
      }}
      data-wp-owned=""
    >
      {/* Mounted before its text changes, so the refresh is announced. */}
      <span role="status" data-wp-owned="">
        {list === "loading" && flows?.length
          ? t("chat.block.flowsRefreshing")
          : ""}
      </span>
      {failed ? (
        <div data-favourite-failure="" data-wp-owned="">
          <LoadFailure
            retrying={favouriting.has(failed.id)}
            onFocus={(event) => {
              favouriteId.current = failed.id;
              favouriteHandoff(event);
            }}
            onRetry={() => favourite(failed.id, failed.value)}
          />
        </div>
      ) : null}
      {flows?.length ? (
        <>
          {list === "failed" || list === "retrying" ? (
            <div data-wp-owned="">
              <LoadFailure
                retrying={list === "retrying"}
                onRetry={onRetryList}
              />
            </div>
          ) : null}
          {conversationUnavailable ? (
            <span id={unavailableReasonId} className="wp-sr" data-wp-owned="">
              {t("chat.conversationUnavailable")}
            </span>
          ) : null}
          <ul data-wp-owned="">
            {flows.map((flow) => (
              <li key={flow.id} data-flow={flow.id} data-wp-owned="">
                <B
                  aria-disabled={conversationUnavailable || undefined}
                  aria-describedby={
                    conversationUnavailable ? unavailableReasonId : undefined
                  }
                  onPress={() => {
                    // Enter and Space activate a button through this click.
                    if (conversationUnavailable) return;
                    if (!client.canPrepareFlow()) return onRunFlow(flow.id);
                    prepared.current = true;
                    setDrawer({ flow, client });
                  }}
                >
                  {flow.title}
                </B>
                <B
                  label={t("chat.block.favourite", { title: flow.title })}
                  aria-pressed={flow.favourite === true}
                  aria-busy={favouriting.has(flow.id) || undefined}
                  onPress={() => favourite(flow.id, !flow.favourite)}
                >
                  <span aria-hidden="true" data-wp-owned="">
                    {flow.favourite ? "★" : "☆"}
                  </span>
                </B>
              </li>
            ))}
          </ul>
        </>
      ) : list === "failed" || list === "retrying" ? (
        <div data-wp-owned="">
          <LoadFailure retrying={list === "retrying"} onRetry={onRetryList} />
        </div>
      ) : (
        <p data-wp-owned="">
          {t(
            list === "loading" && !flows
              ? "chat.block.flowsLoading"
              : "chat.block.flowsEmpty",
          )}
        </p>
      )}
      {drawer ? (
        <FlowDrawer
          key={`${drawer.opened ?? 0}:${drawer.flow.id}`}
          flow={drawer.flow}
          initial={drawer.initial}
          changed={drawer.changed}
          prepare={() => drawer.client.prepareFlow(drawer.flow.id)}
          onRun={(values, document) => {
            onRunFlow(drawer.flow.id, values, document);
            setDrawer(undefined);
          }}
          onCancel={() => {
            setDrawer(undefined);
            void drawer.client.prepareFlow();
          }}
          panel={() => panel.current}
        />
      ) : null}
    </div>
  );
}

export interface FlowDrawerProps {
  flow: FlowSummary;
  // Resolves with the document; nothing means it could not be read.
  prepare(): Promise<Flow | void>;
  // Carries the document the values were given for.
  onRun(values: Record<string, unknown>, document: Flow): void;
  onCancel(): void;
  // Values to start from, where the document still asks for them.
  initial?: Record<string, unknown>;
  // Opened again because the document changed since its last run: it
  // says so and waits for Run, even with nothing to ask.
  changed?: boolean;
  // Where closing goes when the row that opened it is gone.
  panel?(): HTMLElement | null;
}
/**
 * A flow's parameters. Opened by the press on its row, it loads the
 * document itself: whatever the load gives after this drawer closed is
 * dropped, so it never shows, keeps or runs anything.
 */
export function FlowDrawer({
  flow,
  prepare,
  onRun,
  onCancel,
  panel,
  initial,
  changed,
}: FlowDrawerProps) {
  const { client, format: t, primitives, period } = context();
  const snapshot = useWaypointSnapshot();
  const drawerFocus = useDrawerFocus("flow-parameters", undefined, panel);
  const notice = useId();
  const enter = drawerFocus.focusInto;
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  // A switch of conversation closes it, as every chat drawer.
  const retired = useRetiredOnSwitch(true, snapshot.conversationId, onCancel);
  const [document, setDocument] = useState<Flow | undefined>(undefined);
  // A failed load keeps its Retry, busy, while the next attempt runs.
  const [failed, setFailed] = useState<"failed" | "retrying" | undefined>();
  const [attempt, setAttempt] = useState(0);
  const run = useRef(onRun);
  run.current = onRun;
  const body = useRef<HTMLDivElement>(null);
  const handoff = useHandoff(() => [
    body.current?.querySelector("input,button"),
    body.current,
  ]);
  useEffect(() => {
    let open = true;
    prepare().then(
      (prepared) => {
        // This drawer's cleanup may run a little after its client was
        // replaced: a flow with nothing to ask must not run in between.
        if (!open || isReplaced(period)) return;
        // The drawer opens only when documents can be read: nothing means
        // this one could not be, never that it asks for nothing.
        if (!prepared) return setFailed("failed");
        setFailed(undefined);
        // A document with nothing to ask runs at once, unless it changed or
        // the conversation turned unavailable while it loaded; this closure
        // is older than that, so the client is asked now.
        if (
          !prepared.parameters.length &&
          !changed &&
          !client.getSnapshot().conversationUnavailable
        )
          run.current({}, prepared);
        else setDocument(prepared);
      },
      (error: unknown) => {
        if (!open) return;
        // Prepared for a conversation no longer shown: nothing to ask.
        if ((error as { id?: string } | undefined)?.id === "flow-prepare")
          cancel.current();
        else setFailed("failed");
      },
    );
    return () => {
      open = false;
    };
    // A Retry asks again; the drawer's own opening asks once.
  }, [attempt]);
  if (retired) return null;
  return (
    <ModalDrawer
      as={primitives.drawer}
      open
      label={flow.title}
      onClose={onCancel}
      closeLabel={t("chat.close")}
      {...drawerFocus}
      // The notice describes the dialog the skin reports, so it is read as
      // focus enters; a notice mounted with its text is often not announced.
      focusInto={
        enter &&
        ((element: HTMLElement, beforeFocus?: () => void) => {
          if (changed) element.setAttribute("aria-describedby", notice);
          enter(element, beforeFocus);
        })
      }
    >
      <div ref={body} onFocus={handoff} tabIndex={-1} data-wp-owned="">
        {changed ? (
          <p id={notice} data-wp-owned="">
            {t("chat.block.flowChanged")}
          </p>
        ) : null}
        {failed ? (
          <LoadFailure
            retrying={failed === "retrying"}
            unavailable={snapshot.conversationUnavailable}
            onRetry={() => {
              setFailed("retrying");
              setAttempt((value) => value + 1);
            }}
          />
        ) : document ? (
          <FlowForm
            parameters={document.parameters}
            initial={initial}
            unavailable={snapshot.conversationUnavailable}
            onRun={(values) => onRun(values, document)}
            onCancel={onCancel}
          />
        ) : (
          <p role="status" data-wp-owned="">
            {t("chat.block.flowLoading")}
          </p>
        )}
      </div>
    </ModalDrawer>
  );
}

const present = (parameter: FlowParameter, value: unknown) =>
  parameter.type === "boolean" ? true : value !== undefined && value !== "";
// A kept value fits a field of the same name and type (a finite number).
const fits = (parameter: FlowParameter, value: unknown) =>
  typeof value === parameter.type &&
  (parameter.type !== "number" || Number.isFinite(value));
// A parameter's own value in a map of values: a name like `constructor`
// never reads what every object inherits.
const own = (values: Record<string, unknown> | undefined, name: string) =>
  values && Object.hasOwn(values, name) ? values[name] : undefined;
/** A flow's parameters as typed fields, with one guarded Run. */
function FlowForm({
  parameters,
  initial,
  unavailable,
  onRun,
  onCancel,
}: {
  parameters: readonly FlowParameter[];
  initial?: Record<string, unknown>;
  // The conversation is gone: Run says so, and Enter does nothing.
  unavailable: boolean;
  onRun(values: Record<string, unknown>): void;
  onCancel(): void;
}) {
  const { format: t, primitives: ui } = context();
  const Check = ui.checkbox!;
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    Object.fromEntries(
      parameters.map((parameter) => [
        parameter.name,
        fits(parameter, own(initial, parameter.name))
          ? own(initial, parameter.name)
          : (parameter.default ??
            (parameter.type === "boolean" ? false : undefined)),
      ]),
    ),
  );
  const reasonPrefix = useId();
  const [numbers, setNumbers] = useState(
    () => new Map<string, { text: string; invalid: boolean }>(),
  );
  const invalidParameter = parameters.find(
    (parameter) => numbers.get(parameter.name)?.invalid,
  );
  const invalid = invalidParameter !== undefined;
  // One rule for Run and for Enter.
  const missing = parameters.some(
    (parameter) =>
      parameter.required && !present(parameter, own(values, parameter.name)),
  );
  const send = () => {
    if (!missing && !invalid && !unavailable) onRun(values);
  };
  const set = (name: string, value: unknown) =>
    setValues((old) => ({ ...old, [name]: value }));
  return (
    <form
      className="wp-flow-form"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
      data-wp-owned=""
    >
      {parameters.map((parameter, index) => {
        const numeric = numbers.get(parameter.name);
        const numberReason = `${reasonPrefix}-number-${index}`;
        const label = parameter.required
          ? t("chat.block.required", { label: parameter.label })
          : parameter.label;
        const value = own(values, parameter.name);
        return parameter.type === "boolean" ? (
          <Check
            key={parameter.name}
            label={label}
            checked={value === true}
            onChange={(checked) => set(parameter.name, checked)}
          />
        ) : parameter.type === "number" ? (
          <div key={parameter.name} data-wp-owned="">
            <NumberInput
              as={ui.input}
              label={label}
              required={parameter.required}
              invalid={numeric?.invalid || undefined}
              describedBy={numeric?.invalid ? numberReason : undefined}
              value={
                numeric?.invalid
                  ? numeric.text
                  : value === undefined
                    ? ""
                    : String(value)
              }
              onChange={(text, details) => {
                const bad =
                  details?.badInput === true ||
                  (text.trim() !== "" && !Number.isFinite(Number(text)));
                setNumbers((old) =>
                  new Map(old).set(parameter.name, { text, invalid: bad }),
                );
                set(
                  parameter.name,
                  bad || text.trim() === "" ? undefined : Number(text),
                );
              }}
            />
            <div
              id={numberReason}
              role="status"
              className={numeric?.invalid ? "wp-invalid" : undefined}
              data-wp-owned=""
            >
              {numeric?.invalid ? (
                <>
                  <strong data-wp-owned="">{t("form.invalid")}</strong>
                  <p data-wp-owned="">{t("form.number")}</p>
                </>
              ) : null}
            </div>
          </div>
        ) : (
          <ui.input
            key={parameter.name}
            label={label}
            type="text"
            required={parameter.required}
            value={value === undefined ? "" : String(value)}
            onChange={(text) =>
              set(parameter.name, text === "" ? undefined : text)
            }
          />
        );
      })}
      <div className="wp-actions" data-wp-owned="">
        <Submit
          disabled={false}
          blocked={missing || invalid || unavailable}
          reason={t(
            unavailable
              ? "chat.conversationUnavailable"
              : invalid
                ? "chat.block.numberInvalid"
                : "chat.block.runMissing",
            { field: invalidParameter?.label ?? "" },
          )}
          label={t("chat.block.run")}
          onPress={send}
        />
        <ui.button onPress={onCancel}>{t("chat.cancel")}</ui.button>
      </div>
    </form>
  );
}
