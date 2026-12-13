import type { FormSession } from "../core/form-fill";
import type { WaypointClient } from "../core/client";
import { readConfirmation } from "../core/read-confirmation";
import type { PrivateAttachmentPort } from "./form-fill";

export interface PrivateImage {
  reference: string;
  name: string;
  port: PrivateAttachmentPort;
}
interface MaterialSnapshot {
  revision: number;
  text: string;
  references: string;
  files: PrivateImage[];
  ready: boolean;
}
export type PopupMaterial = ReturnType<typeof createPopupMaterial>;

export function removeImages(
  files: readonly PrivateImage[],
): Promise<PromiseSettledResult<void>[]> {
  return Promise.allSettled(
    files.map((file) =>
      Promise.resolve().then(() => file.port.remove(file.reference)),
    ),
  );
}

export function createPopupMaterial(retire: () => void) {
  let state: MaterialSnapshot = {
    revision: 0,
    text: "",
    references: "",
    files: [],
    ready: false,
  };
  let session: FormSession | undefined;
  let client: WaypointClient | undefined;
  let cursor: string | undefined;
  let bound = false;
  let subject: string | null = null;
  let continuity: string | undefined;
  // Ordinary publications cannot confirm a rejected child result.
  let rejected: { read: ReturnType<typeof readConfirmation> } | undefined;
  let switching:
    { target: string; revision: number; valid(): boolean } | undefined;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<MaterialSnapshot>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const clear = (rejectLoaded = false) => {
    const files = state.files;
    rejected = rejectLoaded ? { read: readConfirmation(client) } : undefined;
    bound = false;
    continuity = undefined;
    switching = undefined;
    publish({
      revision: state.revision + 1,
      text: "",
      references: "",
      files: [],
      ready: false,
    });
    retire();
    void removeImages(files);
  };
  const check = (cleared = false) => {
    if (!client) return;
    const at = client.getSnapshot();
    const confirmed = readConfirmation(client);
    const previous = cursor;
    cursor = at.conversationId;
    if (
      previous !== undefined &&
      previous !== cursor &&
      session?.getSnapshot().pending
    )
      session.cancel();

    if (at.conversationUnavailable) {
      if (bound) clear();
      if (state.ready) publish({ ready: false });
    } else if (
      at.conversation?.id === at.conversationId &&
      (!rejected ||
        (confirmed?.kind === "loaded" &&
          confirmed.conversationId === at.conversationId &&
          confirmed.conversation.subject?.key ===
            at.conversation.subject?.key &&
          confirmed !== rejected.read))
    ) {
      const value = at.conversation.subject?.key ?? null;
      if ((!bound || value !== subject) && !cleared) clear();
      subject = value;
      bound = true;
      continuity = at.conversationId;
      if (!state.ready) publish({ ready: true });
    } else if (
      bound &&
      (continuity === at.conversationId ||
        (switching?.target === at.conversationId &&
          switching.revision === state.revision &&
          switching.valid()))
    ) {
      continuity = at.conversationId;
      if (state.ready) publish({ ready: false });
    } else {
      if (bound) clear();
      if (state.ready) publish({ ready: false });
    }
  };
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    bind(nextSession: FormSession, nextClient: WaypointClient) {
      const cleared =
        (session !== undefined && session !== nextSession) ||
        (client !== undefined && client !== nextClient);
      if (cleared) clear();
      if (session !== nextSession) {
        session = nextSession;
        cursor = nextClient.getSnapshot().conversationId;
      }
      if (client !== nextClient) {
        switching = undefined;
        rejected = undefined;
        client = nextClient;
        cursor = nextClient.getSnapshot().conversationId;
      }
      check(cleared);
    },
    check,
    invalidate(revision: number) {
      check();
      if (revision === state.revision) clear(true);
    },
    current(revision: number) {
      check();
      return revision === state.revision;
    },
    admits(revision: number) {
      check();
      return revision === state.revision && state.ready;
    },
    text(value: string, revision: number) {
      check();
      if (revision === state.revision) publish({ text: value });
    },
    references(value: string, revision: number) {
      check();
      if (revision === state.revision) publish({ references: value });
    },
    files(files: PrivateImage[], revision: number) {
      check();
      if (revision === state.revision) publish({ files });
    },
    switchTo(target: string, valid: () => boolean) {
      const marker = { target, revision: state.revision, valid };
      switching = marker;
      return (failed: boolean) => {
        if (switching !== marker) return;
        switching = undefined;
        if (failed && marker.revision === state.revision && marker.valid())
          clear(true);
      };
    },
  };
}
