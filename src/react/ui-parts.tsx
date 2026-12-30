import {
  useContext,
  useId,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import type { ClientSnapshot, WaypointClient } from "../core/client";
import { Context, context, useProvider } from "./provider-context";
import { isReplaced, useWaypointSelector } from "./headless";
import { useChunk, retryingLoad, failedAgain, type Chunk } from "./chunks";
import type { ActionEntry, ActionId } from "./plan-view";
import type { MessageKey } from "./i18n";
import type { PartName, PartProps, Slots } from "./ui";

/** One action as a button; an unavailable one is described and inert. */
export function ActionButton({
  action,
  onPress,
  label,
}: {
  action: ActionEntry;
  onPress(id: ActionId): void;
  // A host-supplied name, shown verbatim instead of the catalogue label.
  label?: string;
}) {
  const { format: t, primitives } = context();
  const B = primitives.button;
  const reason = useId();
  return (
    <>
      <B
        data-action={action.id}
        aria-disabled={action.available ? undefined : true}
        aria-describedby={action.reasonKey ? reason : undefined}
        aria-busy={action.busy ? true : undefined}
        onPress={action.available ? () => onPress(action.id) : undefined}
      >
        {label ??
          (action.countedLabelKey && action.labelValues
            ? t(action.countedLabelKey, action.labelValues)
            : t(action.labelKey))}
      </B>
      {action.reasonKey ? (
        <span id={reason} data-reason={action.id}>
          {t(action.reasonKey, action.reasonValues)}
        </span>
      ) : null}
    </>
  );
}

const refreshVisit = (snapshot: ClientSnapshot) =>
  snapshot.pendingRestoration?.visit ?? snapshot.conversationId;

/** One refresh at a time within a conversation visit. */
export function useRefresh(run: () => Promise<unknown>) {
  const { client, period } = useProvider();
  const visit = useWaypointSelector(refreshVisit, Object.is, client);
  // Keep the reservation if the same client and visit are shown again.
  const [running] = useState(
    () => new WeakMap<WaypointClient, Set<number | string>>(),
  );
  const [, settle] = useState(0);
  const sameVisit = () => refreshVisit(client.getSnapshot()) === visit;
  const press = () => {
    const visits = running.get(client) ?? new Set<number | string>();
    if (visits.has(visit) || isReplaced(period) || !sameVisit()) return;
    visits.add(visit);
    running.set(client, visits);
    settle((count) => count + 1);
    const done = () => {
      visits.delete(visit);
      if (sameVisit()) settle((count) => count + 1);
    };
    void run().then(done, done);
  };
  return { busy: running.get(client)?.has(visit) ?? false, press };
}

/**
 * A load that failed, and its Retry. While the new attempt runs the Retry
 * stays, busy, so focus is never dropped; it goes only when the attempt
 * succeeds, and the caller's handoff then moves focus on.
 */
export function LoadFailure(props: {
  retrying?: boolean;
  // A Retry has failed: the page may need a reload.
  again?: boolean;
  onRetry(): void;
  onFocus?(event: { target: EventTarget }): void;
  unavailable?: boolean;
  message?: MessageKey;
}) {
  const { format: t, primitives } = context();
  const busy = props.retrying || undefined;
  const reasonId = useId();
  // An unavailable conversation blocks Retry as a busy one does, and says why
  // inside the dialog the alert is read in.
  const blocked = busy || props.unavailable;
  // The busy status is its own region beside the alert: a live region
  // inside another may be read twice.
  return (
    <>
      <p role="alert" onFocus={props.onFocus}>
        {t(props.message ?? "chat.failure")}{" "}
        <primitives.button
          aria-disabled={blocked || undefined}
          aria-busy={busy}
          aria-describedby={props.unavailable ? reasonId : undefined}
          onPress={() => {
            // Enter and Space activate a button through this click.
            if (!blocked) props.onRetry();
          }}
        >
          {t("chat.retry")}
        </primitives.button>
      </p>
      {props.unavailable ? (
        <span id={reasonId}>{t("chat.conversationUnavailable")}</span>
      ) : null}
      <span role="status">
        {busy || props.again
          ? t(busy ? "chat.loading" : "chat.reloadPage")
          : ""}
      </span>
    </>
  );
}

/** That a part's code did not load, and the Retry that asks for it again. */
export function ChunkFailure({
  chunk,
  ...props
}: {
  chunk: Chunk<unknown>;
  // Renders the part again, if its code loaded and did not render.
  onRetry?(): void;
  onFocus?(event: { target: EventTarget }): void;
  message?: MessageKey;
}) {
  const load = useChunk(chunk);
  return (
    <LoadFailure
      {...props}
      retrying={retryingLoad(load)}
      again={failedAgain(load)}
      onRetry={() => {
        chunk.retry();
        props.onRetry?.();
      }}
    />
  );
}

export function Part<N extends PartName>({
  name,
  slots,
  children,
  ...props
}: { name: N; slots?: Slots } & PartProps<N>) {
  const provider = useContext(Context);
  const Replacement = provider?.parts?.[name] as
    ComponentType<PartProps<N>> | undefined;
  const slot = slots?.[name] as
    ((props: PartProps<N>) => ReactNode) | undefined;
  const content = slot ? (
    slot({ ...props, children } as PartProps<N>)
  ) : Replacement ? (
    <Replacement {...props}>{children}</Replacement>
  ) : (
    children
  );
  return <div data-part={name}>{content}</div>;
}

/**
 * A file's size, as a person reads it. The composer's picker shows it
 * beside each file, and takes the formatter from here so its lazy chunk
 * stays small.
 */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = Math.round(bytes / 1024);
  if (kilobytes < 1024) return `${kilobytes} kB`;
  return `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB`;
}
