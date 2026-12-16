// @vitest-environment jsdom
import { createRef } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WaypointChat,
  type WaypointChatHandle,
  type MessageDestination,
  type MessageNavigationOptions,
  type MessageNavigationResult,
} from "../../src/react/index";
import { createWaypointClient, type WaypointClient } from "../../src/index";
import type { Message, Conversation } from "../../src/protocol/generated";
import { antdPrimitives } from "../../src/skin-antd/index";
import { config } from "../support/client";
import { installBrowserClock } from "../support/browser-clock";
import {
  installGeometry,
  installResizeObserver,
  type Geometry,
} from "../support/transcript-geometry";
import { TranscriptWindowThresholdContext } from "../../src/react/windowing";

const skins = ["neutral", "antd"] as const;
const clients = new Set<WaypointClient>();
let geometry: Geometry;
let restoreClock: () => void;
let restoreObserver: () => void;
beforeEach(() => {
  restoreClock = installBrowserClock();
  restoreObserver = installResizeObserver();
  geometry = installGeometry();
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.dispose();
  clients.clear();
  geometry.restore();
  restoreObserver();
  restoreClock();
});
const message = (id: string, content = id): Message => ({
  id,
  role: "assistant",
  content,
  blocks: [],
  createdAt: 1,
  status: "completed",
});
const rows = (count = 10) =>
  Array.from({ length: count }, (_, i) => message(`m${i + 1}`));
const destination = (
  messageId = "m2",
  conversationId = "a",
): MessageDestination => ({ version: 1, conversationId, messageId });
const tick = () =>
  act(() => {
    vi.advanceTimersByTime(0);
  });
async function fixture(
  skin: (typeof skins)[number],
  windowed = false,
  custom = false,
  initial = rows(),
) {
  let shown = initial;
  const base = config();
  const client = createWaypointClient({
    ...base,
    conversationId: "a",
    transport: {
      ...base.transport,
      read: async (id) =>
        ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: shown,
        }) as Conversation,
    },
  });
  clients.add(client);
  await client.ready;
  const supplied = custom ? { ...client, signal: undefined } : client;
  const ref = createRef<WaypointChatHandle>();
  const tree = (value = supplied) => (
    <TranscriptWindowThresholdContext value={windowed ? 1 : 500}>
      <input aria-label="Host input" />
      <button type="button">Host navigation</button>
      <WaypointChat
        ref={ref}
        client={value}
        {...(skin === "antd" ? { primitives: antdPrimitives } : {})}
      />
    </TranscriptWindowThresholdContext>
  );
  const view = render(tree());
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  tick();
  const box = geometry.box();
  const host = screen.getByRole("button", { name: "Host navigation" });
  act(() => host.focus());
  return {
    client,
    supplied,
    ref,
    view,
    box,
    host,
    tree,
    article: (id: string) =>
      [...box.querySelectorAll<HTMLElement>("article[data-message-id]")].find(
        (el) => el.dataset.messageId === id,
      ),
    navigate: (target: unknown = destination(), options?: unknown) => {
      let result!: Promise<MessageNavigationResult>;
      act(() => {
        result = ref.current!.navigateToMessage(
          target as MessageDestination,
          options as MessageNavigationOptions,
        );
      });
      return result;
    },
    update: async (next: Message[]) => {
      shown = next;
      await act(async () => {
        await client.refresh();
      });
      geometry.layout();
      tick();
    },
  };
}
for (const skin of skins)
  describe(skin, () => {
    it("navigation-public-types", async () => {
      const f = await fixture(skin);
      expect(typeof f.ref.current?.navigateToMessage).toBe("function");
    });
    it.each([
      null,
      [],
      {},
      { version: 2, conversationId: "a", messageId: "m2" },
      destination(""),
      destination("\ud800"),
      destination("m2", ""),
    ])("invalid-input: %j", async (value) => {
      const f = await fixture(skin);
      const top = f.box.scrollTop;
      expect(await f.navigate(value)).toEqual({
        ok: false,
        code: "invalid-destination",
      });
      expect(f.box.scrollTop).toBe(top);
      expect(document.activeElement).toBe(f.host);
      expect(
        screen.queryByRole("button", { name: "Back to latest" }),
      ).toBeNull();
    });
    it.each([
      null,
      [],
      { focus: "other" },
      { signal: {} },
      { timeoutMs: 0 },
      { timeoutMs: -1 },
      { timeoutMs: 1.5 },
      { timeoutMs: NaN },
      { timeoutMs: Infinity },
      { timeoutMs: 2147483648 },
    ])("deadline-options: %j", async (options) => {
      const f = await fixture(skin);
      expect(await f.navigate(destination(), options)).toEqual({
        ok: false,
        code: "invalid-destination",
      });
    });
    it("wrong-conversation", async () => {
      const f = await fixture(skin);
      expect(await f.navigate(destination("m2", "other"))).toEqual({
        ok: false,
        code: "wrong-conversation",
      });
      expect(f.client.getSnapshot().conversationId).toBe("a");
    });
    it("pre-abort", async () => {
      const f = await fixture(skin);
      const controller = new AbortController();
      controller.abort();
      expect(
        await f.navigate(destination(), { signal: controller.signal }),
      ).toEqual({ ok: false, code: "cancelled" });
      expect(
        screen.queryByRole("button", { name: "Back to latest" }),
      ).toBeNull();
    });
    it("missing-lifetime", async () => {
      const f = await fixture(skin, false, true);
      expect(await f.navigate()).toEqual({ ok: false, code: "unavailable" });
      expect(
        screen.queryByRole("button", { name: "Back to latest" }),
      ).toBeNull();
    });
    it("custom-client-renders", async () => {
      const f = await fixture(skin, false, true);
      expect(f.article("m2")?.textContent).toContain("m2");
      expect(f.box.querySelectorAll("article")).toHaveLength(10);
    });
    it("detached-handle", async () => {
      const f = await fixture(skin);
      const old = f.ref.current!;
      f.view.unmount();
      expect(await old.navigateToMessage(destination())).toEqual({
        ok: false,
        code: "detached",
      });
      expect(
        await old.navigateToMessage(null as unknown as MessageDestination),
      ).toEqual({ ok: false, code: "invalid-destination" });
    });
    it("disposed-client", async () => {
      const f = await fixture(skin);
      act(() => f.client.dispose());
      expect(await f.navigate()).toEqual({ ok: false, code: "disposed" });
    });
    it("replaced-client", async () => {
      const f = await fixture(skin);
      const old = f.ref.current!;
      const next = createWaypointClient(config({ conversationId: "a" }));
      clients.add(next);
      await next.ready;
      f.view.rerender(f.tree(next));
      expect(await old.navigateToMessage(destination())).toEqual({
        ok: false,
        code: "client-changed",
      });
    });
    it("visit-epoch", async () => {
      const f = await fixture(skin);
      const old = f.ref.current!;
      await act(async () => {
        await f.client.switchConversation("b");
        await f.client.switchConversation("a");
      });
      expect(await old.navigateToMessage(destination())).toEqual({
        ok: false,
        code: "wrong-conversation",
      });
      expect(f.ref.current).not.toBe(old);
    });
    it("blocked-chat", async () => {
      const f = await fixture(skin);
      const root = f.box.closest<HTMLElement>(".waypoint")!;
      root.inert = true;
      root.setAttribute("inert", "");
      expect(await f.navigate()).toEqual({ ok: false, code: "unavailable" });
      expect(
        screen.queryByRole("button", { name: "Back to latest" }),
      ).toBeNull();
    });
    it("composition-active-at-admission", async () => {
      const f = await fixture(skin);
      const input = screen.getByRole("textbox", { name: "Host input" });
      act(() => input.focus());
      fireEvent.compositionStart(input);
      expect(await f.navigate()).toEqual({ ok: false, code: "interrupted" });
    });
    it("guard-precedence", async () => {
      const f = await fixture(skin);
      const old = f.ref.current!;
      const controller = new AbortController();
      controller.abort();
      act(() => f.client.dispose());
      expect(
        await f.navigate(destination("m2", "other"), {
          signal: controller.signal,
        }),
      ).toEqual({ ok: false, code: "disposed" });
      f.view.unmount();
      expect(
        await old.navigateToMessage(destination(), {
          signal: controller.signal,
        }),
      ).toEqual({ ok: false, code: "detached" });
    });
  });
