// @vitest-environment jsdom
// A chat, popup or hook given its own client inside another provider. Only
// its own client decides what is retired: the outer provider may change to
// or from that same client without touching it, and replacing the inner
// client retires its work whatever client the outer provider shows.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import {
  useBlockReply,
  usePlanView,
  WaypointChat,
  WaypointProvider,
} from "../../src/react/index";
import { defaults, type ButtonProps } from "../../src/react/ui";
import { FormFillPopup } from "../../src/react/form-fill";
import "../../src/react/form-extras";
import { createFormSession } from "../../src/core/form-session";
import {
  createWaypointClient,
  type WaypointClient,
} from "../../src/core/client";
import type { Message, PlanRecord } from "../../src/protocol/generated";
import samples from "../protocol/samples.json";
import { config } from "../support/client";
import {
  installResizeObserver,
  notifyResize,
} from "../support/transcript-geometry";

type Name = "A" | "B";
type Clients = Record<Name, WaypointClient>;
const path = (...shown: Name[]) => ({ path: shown, name: shown.join(", ") });
const OUTER = [path("B", "A"), path("A", "B"), path("A", "B", "A")];
const INNER = [path("A", "B"), path("A", "B", "A")];
// The chat's parts load on demand: the first test waits for them.
vi.setConfig({ testTimeout: 30_000 });
const messages: Message[] = [
  { id: "u1", role: "user", content: "Hello", blocks: [], createdAt: 1 },
  { id: "a1", role: "assistant", content: "Hi", blocks: [], createdAt: 2 },
];
const opened: WaypointClient[] = [];
let restore: () => void;
beforeEach(() => {
  restore = installResizeObserver();
});
afterEach(() => {
  cleanup();
  restore();
  for (const client of opened.splice(0)) client.dispose();
});

async function make(form: boolean): Promise<WaypointClient> {
  const base = config();
  const client = createWaypointClient({
    ...base,
    accountId: `account-${Math.random()}`,
    attachments: { upload: async () => ({ id: "file" }) },
    versions: {
      regenerate: async () => {},
      edit: async () => {},
      select: async () => {},
    },
    transport: {
      ...base.transport,
      ...(form && {
        negotiate: async () => ({
          protocol: "1.1",
          capabilities: ["form-fill"],
        }),
      }),
      read: async (id) => ({
        protocol: form ? "1.1" : "1.0",
        id,
        title: "Chat",
        messages: form ? [] : structuredClone(messages),
        ...(form && {
          mode: "form-fill" as const,
          subject: {
            key: "item",
            resource: "items",
            label: "Item",
            route: "/items",
            state: "pending" as const,
          },
        }),
      }),
    },
  } as Parameters<typeof createWaypointClient>[0]);
  opened.push(client);
  await client.ready;
  return client;
}
const pair = async (form = false): Promise<Clients> => ({
  A: await make(form),
  B: await make(form),
});
const settle = () =>
  act(async () => {
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
const button = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    (element) =>
      (element.getAttribute("aria-label") ?? element.textContent)?.trim() ===
      name,
  );
const found = <T,>(read: () => T | null | undefined) =>
  waitFor(
    () => {
      const value = read();
      if (value == null) throw new Error("not shown yet");
      return value;
    },
    { timeout: 20_000 },
  );
const kept = new Map<string, () => void>();
function KeepingButton(props: ButtonProps) {
  const name =
    typeof props.children === "string" ? props.children : props.label;
  if (name && props.onPress) kept.set(name, props.onPress);
  return <defaults.button {...props} />;
}
const conversations = [
  { id: "conversation-a", title: "First" },
  { id: "conversation-b", title: "Second" },
];
const chat = (outer: WaypointClient, inner: WaypointClient) => (
  <WaypointProvider client={outer}>
    <WaypointChat
      client={inner}
      conversations={conversations}
      primitives={{ button: KeepingButton }}
    />
  </WaypointProvider>
);
const popup = (
  session: ReturnType<typeof createFormSession>,
  outer: WaypointClient,
  inner: WaypointClient,
) => (
  <WaypointProvider client={outer}>
    <WaypointProvider client={inner}>
      <FormFillPopup session={session} open onClose={() => {}} />
    </WaypointProvider>
  </WaypointProvider>
);
/** A popup whose send never settles, with what it says. */
async function sending(clients: Clients, tree: (name: Name) => [Name, Name]) {
  const session = createFormSession({
    fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
    ids: () => "fill-1",
  });
  for (const client of Object.values(clients))
    client.reply = () => new Promise<never>(() => {});
  const shown = (name: Name) => {
    const [outer, inner] = tree(name);
    return popup(session, clients[outer], clients[inner]);
  };
  return {
    shown,
    send: async () => {
      fireEvent.change(await found(() => document.querySelector("textarea")), {
        target: { value: "private" },
      });
      fireEvent.click(await found(() => button("Generate draft")));
      await settle();
    },
    status: () => document.querySelector(".wp-form-status")?.textContent,
    alert: () => document.querySelector('[role="alert"]')?.textContent,
  };
}
function planned(client: WaypointClient) {
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  record.confirmation!.expiresAt = "2999-01-01T00:00:00Z";
  client.setPlan(record);
  client.keepChangesReview = () =>
    ({
      review: "end-retention",
      remaining: 1,
      acknowledgment: {},
    }) as unknown as ReturnType<WaypointClient["keepChangesReview"]>;
}
function countReplies(client: WaypointClient) {
  const sent: unknown[] = [];
  client.replyOutcome = async (input) => {
    sent.push(input);
    return { accepted: true };
  };
  return sent;
}

describe.each(OUTER)("an outer provider shows $name in turn", ({ path }) => {
  it("and the inner chat keeps its file and its open outline", async () => {
    const clients = await pair();
    const view = render(chat(clients[path[0]!], clients.A));
    const input = await found(() =>
      document.querySelector('input[type="file"]'),
    );
    fireEvent.change(input, {
      target: { files: [new File(["x"], "note.txt", { type: "text/plain" })] },
    });
    await settle();
    fireEvent.click(await found(() => button("Message outline")));
    await settle();
    const state = () => ({
      file: [...document.querySelectorAll("li")].some((item) =>
        item.textContent!.includes("note.txt"),
      ),
      outline: button("Message outline")!.getAttribute("aria-expanded"),
    });
    expect(state()).toEqual({ file: true, outline: "true" });
    for (const name of path.slice(1)) {
      view.rerender(chat(clients[name], clients.A));
      await settle();
    }
    expect(state()).toEqual({ file: true, outline: "true" });
  });

  it("and the inner chat's narrow conversation list stays open", async () => {
    const clients = await pair();
    const view = render(chat(clients[path[0]!], clients.A));
    const root = await found(() => document.querySelector(".waypoint"));
    root.getBoundingClientRect = () =>
      DOMRect.fromRect({ width: 300, height: 600 });
    act(() => notifyResize());
    fireEvent.click(await found(() => button("Conversations")));
    await settle();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    for (const name of path.slice(1)) {
      view.rerender(chat(clients[name], clients.A));
      await settle();
    }
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });

  it("and the inner form still says it is sending", async () => {
    const clients = await pair(true);
    const form = await sending(clients, (name) => [name, "A"]);
    const view = render(form.shown(path[0]!));
    await form.send();
    const said = form.status();
    expect(said).toMatch(/^Sending/);
    for (const name of path.slice(1)) {
      view.rerender(form.shown(name));
      await settle();
    }
    expect(form.status()).toBe(said);
    expect(form.alert()).toBeUndefined();
  });

  it("and hooks given their client keep the reply and the Keep sheet", async () => {
    const clients = await pair();
    planned(clients.A);
    const sent = countReplies(clients.A);
    let cards!: ReturnType<typeof useBlockReply>;
    let plan!: ReturnType<typeof usePlanView>;
    function Host() {
      cards = useBlockReply(clients.A);
      plan = usePlanView(clients.A);
      return null;
    }
    const shown = (name: Name) => (
      <WaypointProvider client={clients[name]}>
        <Host />
      </WaypointProvider>
    );
    const view = render(shown(path[0]!));
    act(() => plan.press("keep"));
    expect(plan.sheet).not.toBeNull();
    const { reply } = cards;
    for (const name of path.slice(1)) view.rerender(shown(name));
    expect(plan.sheet).not.toBeNull();
    await act(() => reply({ id: "card" }, { kind: "action", actionId: "go" }));
    expect(sent).toHaveLength(1);
  });
});

describe.each(INNER)(
  "under a provider on A, the inner client is $name in turn",
  ({ path }) => {
    it("and a reply a hook gave before sends nothing", async () => {
      const clients = await pair();
      const sent = { A: countReplies(clients.A), B: countReplies(clients.B) };
      let cards!: ReturnType<typeof useBlockReply>;
      function Host({ client }: { client: WaypointClient }) {
        cards = useBlockReply(client);
        return null;
      }
      const shown = (name: Name) => (
        <WaypointProvider client={clients.A}>
          <Host client={clients[name]} />
        </WaypointProvider>
      );
      const view = render(shown("A"));
      const { reply } = cards;
      for (const name of path.slice(1)) view.rerender(shown(name));
      const answer = { kind: "action", actionId: "go" } as const;
      await act(() => reply({ id: "card" }, answer));
      expect(sent).toEqual({ A: [], B: [] });
      await act(() => cards.reply({ id: "card" }, answer));
      expect(sent[path.at(-1)!]).toHaveLength(1);
    });

    it("and a Regenerate kept from before asks nothing", async () => {
      const clients = await pair();
      const asked: Name[] = [];
      for (const name of ["A", "B"] as const)
        clients[name].regenerate = async () => {
          asked.push(name);
        };
      kept.clear();
      const view = render(chat(clients.A, clients.A));
      const regenerate = await found(() => kept.get("Regenerate"));
      for (const name of path.slice(1)) {
        view.rerender(chat(clients.A, clients[name]));
        await settle();
      }
      act(() => regenerate());
      expect(asked).toEqual([]);
    });

    it("and the form says its interrupted send failed", async () => {
      const clients = await pair(true);
      const form = await sending(clients, (name) => ["A", name]);
      const view = render(form.shown("A"));
      await form.send();
      expect(form.alert()).toBeUndefined();
      for (const name of path.slice(1)) {
        view.rerender(form.shown(name));
        await settle();
        // Said to whoever sees the form next; another change clears it.
        if (name === "B")
          expect(form.alert() ?? "").toContain(
            "The request could not be completed.",
          );
      }
      expect(form.status()).toBe("");
    });
  },
);
