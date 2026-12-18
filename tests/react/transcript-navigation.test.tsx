// @vitest-environment jsdom
import { createRef, useLayoutEffect, useRef, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WaypointChat,
  useWaypointSnapshot,
  type WaypointChatHandle,
  type WaypointChatProps,
  type MessageDestination,
  type MessageNavigationOptions,
  type MessageNavigationResult,
} from "../../src/react/index";
import { createWaypointClient, type WaypointClient } from "../../src/index";
import type { TransportEvent } from "../../src/core/client";
import type { Message, Conversation } from "../../src/protocol/generated";
import { antdPrimitives } from "../../src/skin-antd/index";
import { config } from "../support/client";
import { awaitedHost, user as storedUser } from "../support/awaited";
import { installBrowserClock } from "../support/browser-clock";
import {
  installGeometry,
  installResizeObserver,
  type Geometry,
} from "../support/transcript-geometry";
import { TranscriptWindowThresholdContext } from "../../src/react/windowing";
import * as transcriptWindow from "../../src/react/windowing";

const skins = ["neutral", "antd"] as const;
const clients = new Set<WaypointClient>();
const speechObservers = new Set<MutationObserver>();
const revealRestores = new Set<() => void>();
let geometry: Geometry;
let restoreClock: () => void;
let restoreObserver: () => void;
beforeEach(() => {
  restoreClock = installBrowserClock();
  restoreObserver = installResizeObserver();
  geometry = installGeometry();
});
afterEach(() => {
  for (const restore of revealRestores) restore();
  revealRestores.clear();
  for (const observer of speechObservers) observer.disconnect();
  speechObservers.clear();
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
  props: Partial<WaypointChatProps> = {},
) {
  let shown = initial;
  let replacement = "Replacement body";
  const replaceBody = (id: string, content: string, index?: number) => {
    shown = shown.map((row) =>
      row.id === id
        ? {
            ...row,
            content,
            ...(index === undefined ? {} : { versionIndex: index }),
          }
        : row,
    );
  };
  const base = config();
  const client = createWaypointClient({
    ...base,
    conversationId: "a",
    versions: {
      edit: async (value) => replaceBody(value.messageId, value.content),
      regenerate: async (value) => replaceBody(value.messageId, replacement),
      select: async (value) =>
        replaceBody(value.messageId, replacement, value.index),
    },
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
        {...props}
      />
    </TranscriptWindowThresholdContext>
  );
  const view = render(tree());
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  tick();
  const box = geometry.box();
  const host = screen.getByText("Host navigation", {
    selector: "button",
    exact: true,
  });
  act(() => host.focus());
  return {
    client,
    supplied,
    ref,
    view,
    box,
    host,
    tree,
    replace: async (
      producer: "edit" | "regenerate" | "select",
      id: string,
      content: string,
    ) => {
      replacement = content;
      await act(async () => {
        if (producer === "edit") await client.editMessage(id, content);
        if (producer === "regenerate") await client.regenerate(id);
        if (producer === "select") await client.selectVersion(id, 2);
        await vi.dynamicImportSettled();
      });
      geometry.layout();
      tick();
    },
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
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function settle() {
  await act(async () => {
    await Promise.resolve();
  });
  tick();
}
function latestRegion() {
  return within(
    document.querySelector<HTMLElement>("[data-back-to-latest]") ??
      document.createElement("div"),
  );
}
function holdLoad(f: Awaited<ReturnType<typeof fixture>>) {
  const held = deferred<boolean>();
  const load = vi.spyOn(f.client, "loadMessage").mockReturnValue(held.promise);
  return { ...held, load };
}
function holdReveals(accept: (id: string) => boolean) {
  const queued: Array<{
    id: string;
    run: () => void;
    mounted: boolean;
    windowed: boolean;
  }> = [];
  const original = transcriptWindow.useTranscriptWindow;
  const seam = vi
    .spyOn(transcriptWindow, "useTranscriptWindow")
    .mockImplementation((...args) => {
      const current = original(...args);
      return {
        ...current,
        reveal(id: string, then: () => void, missing?: () => void): void {
          current.reveal(
            id,
            accept(id)
              ? () => {
                  const mounted = [
                    ...(args[1].current?.querySelectorAll(
                      "article[data-message-id]",
                    ) ?? []),
                  ].some((row) => row.getAttribute("data-message-id") === id);
                  queued.push({
                    id,
                    run: then,
                    mounted,
                    windowed: current.windowed,
                  });
                }
              : then,
            missing,
          );
        },
      };
    });
  revealRestores.add(() => seam.mockRestore());
  return queued;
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
        latestRegion().queryByRole("button", { name: /^Back to latest/ }),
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
        latestRegion().queryByRole("button", { name: /^Back to latest/ }),
      ).toBeNull();
    });
    it("missing-lifetime", async () => {
      const f = await fixture(skin, false, true);
      expect(await f.navigate()).toEqual({ ok: false, code: "unavailable" });
      expect(
        latestRegion().queryByRole("button", { name: /^Back to latest/ }),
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
    for (const kind of ["hidden", "inert", "modal"] as const)
      it(`blocked-chat: ${kind}`, async () => {
        const f = await fixture(skin);
        const root = f.box.closest<HTMLElement>(".waypoint")!;
        const modal = document.createElement("div");
        if (kind === "hidden") root.style.display = "none";
        if (kind === "inert") root.setAttribute("inert", "");
        if (kind === "modal") {
          modal.setAttribute("role", "dialog");
          modal.setAttribute("aria-modal", "true");
          document.body.append(modal);
        }
        try {
          expect(await f.navigate()).toEqual({
            ok: false,
            code: "unavailable",
          });
          expect(root.querySelector("[data-back-to-latest]")).toBeNull();
          expect(document.activeElement).toBe(f.host);
          expect(navigationStatus(f).textContent).toBe("");
        } finally {
          modal.remove();
        }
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

for (const skin of skins)
  for (const windowed of [false, true])
    for (const following of [false, true])
      for (const focus of ["preserve", "message"] as const)
        describe(`${skin}, windowed=${windowed}, following=${following}, focus=${focus}`, () => {
          const start = async (initial = rows()) => {
            const f = await fixture(skin, windowed, false, initial);
            if (!following) {
              act(() => geometry.user("wheel", -10000));
              tick();
              act(() => vi.advanceTimersByTime(151));
            }
            return f;
          };
          it(
            focus === "preserve" ? "loaded-preserve" : "loaded-focus",
            async () => {
              const f = await start(rows(40));
              const result = f.navigate(destination(), { focus });
              await act(async () => {
                await import("../../src/react/message-navigation");
              });
              expect(await result).toEqual({
                ok: true,
                focus: focus === "message" ? "message" : "preserved",
              });
              expect(f.article("m2")).toBeDefined();
              expect(f.box.scrollTop).toBe(100);
              expect(document.activeElement).toBe(
                focus === "message" ? f.article("m2") : f.host,
              );
              expect(
                latestRegion().getByRole("button", { name: /^Back to latest/ }),
              ).toBeDefined();
            },
          );
          it("end-still-paused", async () => {
            const f = await start();
            expect((await f.navigate(destination("m10"), { focus })).ok).toBe(
              true,
            );
            expect(geometry.end()).toBe(0);
            expect(
              latestRegion().getByRole("button", { name: /^Back to latest/ }),
            ).toBeDefined();
          });
          it("end-still-paused: fitting transcript", async () => {
            const f = await start(rows(1));
            expect(f.box.scrollHeight).toBeLessThanOrEqual(f.box.clientHeight);
            expect(await f.navigate(destination("m1"), { focus })).toEqual({
              ok: true,
              focus: focus === "message" ? "message" : "preserved",
            });
            expect(geometry.end()).toBe(0);
            expect(
              latestRegion().getByRole("button", { name: /^Back to latest/ }),
            ).toBeDefined();
            expect(document.activeElement).toBe(
              focus === "message" ? f.article("m1") : f.host,
            );
          });
          it("load-body", async () => {
            const f = await start();
            const held = holdLoad(f);
            const top = f.box.scrollTop;
            const done = vi.fn();
            const result = f
              .navigate(destination("older"), { focus })
              .then(done);
            await act(async () => {
              await import("../../src/react/message-navigation");
            });
            await settle();
            expect(held.load).toHaveBeenCalledOnce();
            expect(done).not.toHaveBeenCalled();
            expect(f.box.scrollTop).toBe(top);
            expect(document.activeElement).toBe(f.host);
            expect(
              latestRegion().getByRole("button", { name: /^Back to latest/ }),
            ).toBeDefined();
            act(() => held.resolve(false));
            await settle();
            await result;
            expect(done).toHaveBeenCalledExactlyOnceWith({
              ok: false,
              code: "unavailable",
            });
          });
          it("load-then-reveal", async () => {
            const f = await start();
            const held = holdLoad(f);
            const result = f.navigate(destination("older"), { focus });
            await f.update([message("older"), ...rows()]);
            act(() => held.resolve(true));
            await settle();
            expect(await result).toEqual({
              ok: true,
              focus: focus === "message" ? "message" : "preserved",
            });
            expect(f.box.scrollTop).toBe(0);
          });
          for (const kind of ["false", "throw"])
            it(`load-unavailable: ${kind}`, async () => {
              const f = await start();
              const held = holdLoad(f);
              const top = f.box.scrollTop;
              const result = f.navigate(destination("older"), { focus });
              act(() => {
                if (kind === "false") held.resolve(false);
                else held.reject(new Error("Private transport detail"));
              });
              await settle();
              expect(await result).toEqual({ ok: false, code: "unavailable" });
              expect(f.box.scrollTop).toBe(top);
              expect(document.activeElement).toBe(f.host);
              expect(f.box.closest(".waypoint")?.textContent).not.toContain(
                "Private transport detail",
              );
            });
          it("abort-pending", async () => {
            const f = await start();
            const held = holdLoad(f);
            const controller = new AbortController();
            const result = f.navigate(destination("older"), {
              focus,
              signal: controller.signal,
            });
            await act(async () => {
              await vi.dynamicImportSettled();
            });
            act(() => controller.abort());
            expect(await result).toEqual({ ok: false, code: "cancelled" });
            expect(held.load).toHaveBeenCalledOnce();
          });
          it("navigation-timeout", async () => {
            const f = await start();
            holdLoad(f);
            const result = f.navigate(destination("older"), { focus });
            act(() => vi.advanceTimersByTime(29999));
            const done = vi.fn();
            void result.then(done);
            await settle();
            expect(done).not.toHaveBeenCalled();
            act(() => vi.advanceTimersByTime(1));
            expect(await result).toEqual({ ok: false, code: "timeout" });
          });
          it("invalid-keeps-current", async () => {
            const f = await start();
            const held = holdLoad(f);
            const result = f.navigate(destination("older"), { focus });
            expect(await f.navigate(null)).toEqual({
              ok: false,
              code: "invalid-destination",
            });
            await f.update([message("older"), ...rows()]);
            act(() => held.resolve(true));
            await settle();
            expect((await result).ok).toBe(true);
          });
          it("newest-wins", async () => {
            const f = await start();
            const held = holdLoad(f);
            const first = f.navigate(destination("older"), { focus });
            const second = f.navigate(destination("m3"), { focus });
            expect(await first).toEqual({ ok: false, code: "superseded" });
            expect((await second).ok).toBe(true);
            act(() => held.resolve(false));
            await settle();
            expect(f.box.scrollTop).toBe(200);
          });
          it("gesture-before-reveal", async () => {
            const f = await start();
            const held = holdLoad(f);
            const result = f.navigate(destination("older"), { focus });
            fireEvent.wheel(f.box);
            expect(await result).toEqual({ ok: false, code: "interrupted" });
            act(() => held.resolve(false));
            await settle();
            expect(document.activeElement).toBe(f.host);
          });
          it("latest-wins", async () => {
            const f = await start();
            const held = holdLoad(f);
            const result = f.navigate(destination("older"), { focus });
            fireEvent.click(
              latestRegion().getByRole("button", { name: /^Back to latest/ }),
            );
            expect(await result).toEqual({ ok: false, code: "superseded" });
            act(() => held.resolve(false));
            await settle();
            expect(geometry.end()).toBe(0);
            expect(
              latestRegion().queryByRole("button", { name: /^Back to latest/ }),
            ).toBeNull();
          });
          it("load-lifecycle-race", async () => {
            const f = await start();
            const held = holdLoad(f);
            const result = f.navigate(destination("older"), { focus });
            act(() => f.client.dispose());
            expect(await result).toEqual({ ok: false, code: "disposed" });
            act(() => held.resolve(true));
            await settle();
            expect(document.activeElement).toBe(f.host);
          });
          it("empty-while-loading", async () => {
            const f = await start();
            const held = holdLoad(f);
            const result = f.navigate(destination("older"), { focus });
            const done = vi.fn();
            void result.then(done);
            await f.update([]);
            expect(done).not.toHaveBeenCalled();
            await f.update([message("older")]);
            act(() => held.resolve(true));
            await settle();
            expect((await result).ok).toBe(true);
            expect(
              latestRegion().getByRole("button", { name: /^Back to latest/ }),
            ).toBeDefined();
          });
          it("empty-snapshot-paused", async () => {
            const f = await start();
            expect((await f.navigate(destination(), { focus })).ok).toBe(true);
            await f.update([]);
            expect(f.box.scrollTop).toBe(0);
            expect(
              latestRegion().getByRole("button", { name: /^Back to latest/ }),
            ).toBeDefined();
          });
          it("append-preserves-target", async () => {
            const f = await start();
            await f.navigate(destination(), { focus });
            const top = f.box.scrollTop;
            await f.update(rows(12));
            expect(f.box.scrollTop).toBe(top);
            expect(
              latestRegion().getByRole("button", { name: /^Back to latest/ }),
            ).toBeDefined();
          });
        });

async function outline(f: Awaited<ReturnType<typeof fixture>>) {
  fireEvent.click(screen.getByRole("button", { name: "Message outline" }));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  return (id: string) =>
    f.box
      .closest(".waypoint")!
      .querySelector<HTMLElement>(`[data-outline-link="${id}"]`)!;
}
for (const skin of skins)
  for (const producer of ["outline", "feed", "fragment"] as const)
    describe(`${skin}, ${producer}`, () => {
      it("internal-navigation-after-host", async () => {
        const f = await fixture(skin, true, false, rows(40));
        const link = producer === "outline" ? await outline(f) : undefined;
        if (producer === "feed") act(() => f.article("m40")!.focus());
        const held = holdLoad(f);
        const done = vi.fn();
        const speech = recordNavigationSpeech(f);
        const result = f.navigate(destination("older"), { focus: "message" });
        void result.then(done);
        await act(async () => {
          await vi.dynamicImportSettled();
        });
        await f.update([message("older"), ...rows(40)]);
        expect(held.load).toHaveBeenCalledExactlyOnceWith("older");
        expect(done).not.toHaveBeenCalled();
        if (producer === "outline") fireEvent.click(link!("m2"));
        if (producer === "feed")
          fireEvent.keyDown(f.article("m40")!, { key: "PageUp" });
        if (producer === "fragment") {
          const prefix = f.article("m40")!.id.slice(0, -3);
          act(() => {
            history.replaceState(null, "", `#${prefix}m2`);
            window.dispatchEvent(new HashChangeEvent("hashchange"));
          });
        }
        await settle();
        expect(done).toHaveBeenCalledExactlyOnceWith({
          ok: false,
          code: "superseded",
        });
        const top = f.box.scrollTop;
        const focus = document.activeElement;
        const status = navigationStatus(f).textContent;
        const said = [...speech];
        const positioned = geometry.behaviors.length;
        act(() => held.resolve(true));
        await settle();
        expect(await result).toEqual({ ok: false, code: "superseded" });
        expect(done).toHaveBeenCalledTimes(1);
        expect(f.box.scrollTop).toBe(top);
        expect(geometry.behaviors).toHaveLength(positioned);
        expect(document.activeElement).toBe(focus);
        expect(navigationStatus(f).textContent).toBe(status);
        expect(speech).toEqual(said);
        history.replaceState(null, "", location.pathname);
      });
      it("internal-reveal-before-host", async () => {
        let heldTarget: string | undefined;
        const callbacks = holdReveals((id) => id === heldTarget);
        const f = await fixture(skin, true, false, rows(40));
        const link = producer === "outline" ? await outline(f) : undefined;
        const first = f.box.querySelector<HTMLElement>(
          "article[data-message-id]",
        )!;
        heldTarget =
          producer === "feed"
            ? `m${Number(first.dataset.messageId!.slice(1)) - 1}`
            : "m2";
        if (producer === "feed") act(() => first.focus());
        const prefix = f.article("m40")!.id.slice(0, -3);
        const speech = recordNavigationSpeech(f);
        act(() => {
          if (producer === "outline") fireEvent.click(link!("m2"));
          if (producer === "feed") fireEvent.keyDown(first, { key: "PageUp" });
          if (producer === "fragment") {
            history.replaceState(null, "", `#${prefix}m2`);
            window.dispatchEvent(new HashChangeEvent("hashchange"));
          }
        });
        await settle();
        expect(callbacks).toHaveLength(1);
        expect(callbacks[0]).toMatchObject({
          id: heldTarget,
          mounted: true,
          windowed: true,
        });
        const oldTarget = heldTarget;
        heldTarget = undefined;
        history.replaceState(null, "", location.pathname);
        const done = vi.fn();
        const result = f.navigate(
          destination(producer === "feed" ? oldTarget : "m3"),
          { focus: "message" },
        );
        void result.then(done);
        await act(async () => {
          await vi.dynamicImportSettled();
        });
        expect(await result).toEqual({ ok: true, focus: "message" });
        expect(done).toHaveBeenCalledTimes(1);
        expect(f.article(oldTarget)?.isConnected).toBe(true);
        const top = f.box.scrollTop;
        const focus = document.activeElement;
        const status = navigationStatus(f).textContent;
        const said = [...speech];
        const positioned = geometry.behaviors.length;
        for (let attempt = 0; attempt < 2; attempt++) {
          act(() => callbacks[0]!.run());
          await settle();
          expect(f.box.scrollTop).toBe(top);
          expect(geometry.behaviors).toHaveLength(positioned);
          expect(document.activeElement).toBe(focus);
          expect(navigationStatus(f).textContent).toBe(status);
          expect(speech).toEqual(said);
          expect(done).toHaveBeenCalledTimes(1);
        }
      });
      describe("queued effects", () => {
        let queued: Awaited<ReturnType<typeof fixture>>;
        let link: Awaited<ReturnType<typeof outline>> | undefined;
        let heldTarget: string | undefined;
        let callbacks: ReturnType<typeof holdReveals>;
        beforeEach(async () => {
          heldTarget = undefined;
          callbacks = holdReveals((id) => id === heldTarget);
          queued = await fixture(skin, true, false, rows(40));
          link = producer === "outline" ? await outline(queued) : undefined;
        });
        for (const retirement of [
          "wheel",
          "dispose",
          "visit",
          "replace",
          "unmount",
          "announcement",
        ] as const)
          it(`queued-effect-generation: ${retirement}`, async () => {
            const f = queued;
            const speech = recordNavigationSpeech(f);
            const first = f.box.querySelector<HTMLElement>(
              "article[data-message-id]",
            )!;
            if (producer === "feed") act(() => first.focus());
            const prefix = f.article("m40")!.id.slice(0, -3);
            const next =
              retirement === "replace"
                ? createWaypointClient(config({ conversationId: "a" }))
                : undefined;
            if (next) {
              clients.add(next);
              await next.ready;
            }
            let top = f.box.scrollTop;
            const done = vi.fn();
            let result: Promise<MessageNavigationResult> | undefined;
            let switched:
              ReturnType<WaypointClient["switchConversation"]> | undefined;
            heldTarget =
              producer === "feed"
                ? `m${Number(first.dataset.messageId!.slice(1)) - 1}`
                : "m2";
            act(() => {
              if (producer === "outline") fireEvent.click(link!("m2"));
              if (producer === "feed")
                fireEvent.keyDown(first, { key: "PageUp" });
              if (producer === "fragment") {
                history.replaceState(null, "", `#${prefix}m2`);
                window.dispatchEvent(new HashChangeEvent("hashchange"));
                history.replaceState(null, "", location.pathname);
              }
            });
            await settle();
            expect(callbacks).toHaveLength(1);
            expect(callbacks[0]).toMatchObject({
              id: heldTarget,
              mounted: true,
              windowed: true,
            });
            heldTarget = undefined;
            top = f.box.scrollTop;
            act(() => {
              if (retirement === "wheel") fireEvent.wheel(f.box);
              if (retirement === "dispose") f.client.dispose();
              if (retirement === "visit")
                switched = f.client.switchConversation("other");
              if (retirement === "replace") f.view.rerender(f.tree(next!));
              if (retirement === "unmount") f.view.unmount();
              if (retirement === "announcement") {
                result = f.ref.current!.navigateToMessage(
                  destination(
                    producer === "feed" ? first.dataset.messageId! : "m40",
                  ),
                );
                void result.then(done);
              }
            });
            await act(async () => {
              await switched;
              await vi.dynamicImportSettled();
            });
            await settle();
            if (retirement === "announcement") {
              expect(await result).toEqual({ ok: true, focus: "preserved" });
              expect(done).toHaveBeenCalledExactlyOnceWith({
                ok: true,
                focus: "preserved",
              });
              expect(speech).toEqual([
                "Message shown. Following new messages is paused.",
              ]);
              expect(document.activeElement).toBe(
                producer === "feed" ? first : f.host,
              );
            } else {
              expect(speech).toEqual([]);
              expect(navigationStatus(f)?.textContent ?? "").toBe("");
              if (retirement === "unmount")
                expect(document.activeElement).toBe(document.body);
              else if (
                producer === "feed" &&
                (retirement === "visit" || retirement === "replace")
              )
                // The focused article left with its conversation.
                expect(document.activeElement).toBe(
                  f.view.getByRole("textbox", { name: "Message" }),
                );
              else
                expect(document.activeElement).toBe(
                  producer === "feed" ? first : f.host,
                );
            }
            if (retirement === "unmount") expect(f.box.scrollTop).toBe(top);
            else if (retirement === "announcement" && producer === "feed") {
              const target = first.getBoundingClientRect();
              const box = f.box.getBoundingClientRect();
              expect(target.top).toBeGreaterThanOrEqual(box.top);
              expect(target.bottom).toBeLessThanOrEqual(box.bottom);
            } else expect(geometry.end()).toBe(0);
            const finalTop = f.box.scrollTop;
            const finalFocus = document.activeElement;
            const finalSpeech = [...speech];
            const finalStatus = navigationStatus(f).textContent;
            const positioned = geometry.behaviors.length;
            for (let attempt = 0; attempt < 2; attempt++) {
              act(() => callbacks[0]!.run());
              await settle();
              expect(f.box.scrollTop).toBe(finalTop);
              expect(geometry.behaviors).toHaveLength(positioned);
              expect(document.activeElement).toBe(finalFocus);
              expect(navigationStatus(f).textContent).toBe(finalStatus);
              expect(speech).toEqual(finalSpeech);
            }
            if (result) expect(done).toHaveBeenCalledTimes(1);
            history.replaceState(null, "", location.pathname);
          });
      });
    });

for (const skin of skins)
  for (const windowed of [false, true])
    for (const producer of ["edit", "regenerate", "select"] as const)
      describe(`${skin}, windowed=${windowed}, ${producer}`, () => {
        const initial = () =>
          rows().map((row) =>
            row.id === "m2"
              ? {
                  ...row,
                  role:
                    producer === "edit"
                      ? ("user" as const)
                      : ("assistant" as const),
                  content: "[Read details](https://example.test/details)",
                  versionIndex: 1,
                  versionCount: 2,
                }
              : row,
          );
        it("inactive-navigation-writers: body replacement without navigation", async () => {
          const f = await fixture(skin, windowed, false, initial());
          const link = f.article("m2")!.querySelector<HTMLAnchorElement>("a")!;
          act(() => link.focus());
          const top = f.box.scrollTop;
          await f.replace(producer, "m2", "Replacement plain text");
          expect(link.isConnected).toBe(false);
          expect(document.activeElement).toBe(document.body);
          expect(f.box.scrollTop).toBe(top);
          expect(navigationStatus(f).textContent).toBe("");
          expect(
            latestRegion().queryByRole("button", { name: /^Back to latest/ }),
          ).toBeNull();
        });
        for (const focus of ["preserve", "message"] as const)
          it(`body-replaces-focused-descendant: retained ${focus}`, async () => {
            const f = await fixture(skin, windowed, false, initial());
            const article = f.article("m2")!;
            const link = article.querySelector<HTMLAnchorElement>("a")!;
            const speech = recordNavigationSpeech(f);
            act(() => link.focus());
            const result = f.navigate(destination(), { focus });
            const done = vi.fn();
            void result.then(done);
            await act(async () => {
              await vi.dynamicImportSettled();
            });
            expect(await result).toEqual({
              ok: true,
              focus: focus === "message" ? "message" : "preserved",
            });
            expect(document.activeElement).toBe(link);
            await settle();
            const top = f.box.scrollTop;
            const status = navigationStatus(f).textContent;
            const said = [...speech];
            await f.replace(producer, "m2", "Replacement plain text");
            expect(link.isConnected).toBe(false);
            expect(f.article("m2")).toBe(article);
            expect(document.activeElement).toBe(article);
            expect(f.box.scrollTop).toBe(top);
            expect(navigationStatus(f).textContent).toBe(status);
            expect(speech).toEqual(said);
            expect(done).toHaveBeenCalledTimes(1);
          });
        it("body-replaces-focused-descendant", async () => {
          const f = await fixture(skin, windowed, false, initial());
          await f.navigate(destination(), { focus: "message" });
          fireEvent.click(
            latestRegion().getByRole("button", { name: /^Back to latest/ }),
          );
          const link = f.article("m2")!.querySelector<HTMLAnchorElement>("a")!;
          act(() => link.focus());
          await f.replace(producer, "m2", "Replacement body");
          expect(link.isConnected).toBe(false);
          expect(document.activeElement).toBe(f.article("m2"));
          expect(
            latestRegion().queryByRole("button", { name: /^Back to latest/ }),
          ).toBeNull();
          expect(geometry.end()).toBe(0);
        });
        for (const focused of ["article", "descendant"])
          it(`body-replacement-retains-completed-focus: ${focused}`, async () => {
            const f = await fixture(skin, windowed, false, initial());
            await f.navigate(destination(), { focus: "message" });
            fireEvent.click(
              latestRegion().getByRole("button", { name: /^Back to latest/ }),
            );
            const target =
              focused === "article"
                ? f.article("m2")!
                : f.article("m2")!.querySelector<HTMLAnchorElement>("a")!;
            act(() => target.focus());
            await f.replace(
              producer,
              "m2",
              "[Updated details](https://example.test/details)",
            );
            expect(target.isConnected).toBe(true);
            expect(document.activeElement).toBe(target);
            expect(
              latestRegion().queryByRole("button", { name: /^Back to latest/ }),
            ).toBeNull();
            expect(geometry.end()).toBe(0);
          });
        it("body-replacement-reader-focus", async () => {
          const f = await fixture(skin, windowed, false, initial());
          await f.navigate(destination(), { focus: "message" });
          act(() =>
            f.article("m2")!.querySelector<HTMLAnchorElement>("a")!.focus(),
          );
          act(() => f.host.focus());
          await f.replace(producer, "m2", "Replacement body");
          expect(document.activeElement).toBe(f.host);
        });
        it("body-replacement-interrupts-pending", async () => {
          const f = await fixture(skin, windowed, false, initial());
          act(() =>
            f.article("m2")!.querySelector<HTMLAnchorElement>("a")!.focus(),
          );
          const held = holdLoad(f);
          const result = f.navigate(destination("older"), { focus: "message" });
          await f.replace(producer, "m2", "Replacement body");
          expect(await result).toEqual({ ok: false, code: "interrupted" });
          expect(document.activeElement).toBe(document.body);
          act(() => held.resolve(false));
          await settle();
          expect(document.activeElement).toBe(document.body);
        });
        it("body-replacement-keeps-pending", async () => {
          const f = await fixture(skin, windowed, false, initial());
          act(() =>
            f.article("m2")!.querySelector<HTMLAnchorElement>("a")!.focus(),
          );
          const held = holdLoad(f);
          const result = f.navigate(destination("older"), { focus: "message" });
          const done = vi.fn();
          void result.then(done);
          const before = document.activeElement;
          await f.replace(
            producer,
            "m2",
            "[Updated details](https://example.test/details)",
          );
          expect(document.activeElement).toBe(before);
          expect(done).not.toHaveBeenCalled();
          act(() => held.resolve(false));
          await settle();
          expect(await result).toEqual({ ok: false, code: "unavailable" });
        });
      });

const navigationStatus = (f: Awaited<ReturnType<typeof fixture>>) =>
  f.box
    .closest(".waypoint")!
    .querySelector<HTMLElement>("[data-navigation-status]")!;
function recordNavigationSpeech(f: Awaited<ReturnType<typeof fixture>>) {
  const status = navigationStatus(f);
  const writes: string[] = [];
  const observer = new MutationObserver(() => {
    const text = status.textContent;
    if (text) writes.push(text);
  });
  observer.observe(status, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  speechObservers.add(observer);
  return writes;
}
for (const skin of skins)
  describe(`${skin}, focus and speech`, () => {
    it("navigation-status", async () => {
      const f = await fixture(skin);
      const held = holdLoad(f);
      const result = f.navigate(destination("older"));
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(navigationStatus(f)?.textContent).toBe("Loading message.");
      expect(navigationStatus(f)?.getAttribute("aria-live")).toBe("polite");
      await act(async () => {
        held.resolve(false);
        await result;
      });
      expect(await result).toEqual({ ok: false, code: "unavailable" });
      expect(navigationStatus(f).textContent).toBe(
        "Message could not be shown.",
      );
      await f.navigate();
      expect(navigationStatus(f).textContent).toBe(
        "Message shown. Following new messages is paused.",
      );
      await f.navigate(destination("m3"), { focus: "message" });
      expect(navigationStatus(f).textContent).toBe("");
    });
    it("navigation-status-locales", async () => {
      const f = await fixture(skin, false, false, rows(), { locale: "zh-CN" });
      const held = holdLoad(f);
      const result = f.navigate(destination("older"), { timeoutMs: 1 });
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(navigationStatus(f)?.textContent).toBe("正在加载消息。");
      await act(async () => {
        vi.advanceTimersByTime(1);
        await result;
      });
      expect(navigationStatus(f).textContent).toBe("消息导航超时。");
      act(() => held.resolve(false));
      await act(async () => {
        await Promise.resolve();
      });
      await f.navigate();
      expect(navigationStatus(f).textContent).toBe(
        "消息已显示。已暂停跟随新消息。",
      );
    });
    for (const outcome of ["preserved", "unavailable"] as const)
      it(`repeat-status: ${outcome}`, async () => {
        const f = await fixture(skin);
        const held = holdLoad(f);
        const target = destination(outcome === "unavailable" ? "older" : "m2");
        const first = f.navigate(target);
        await act(async () => {
          await vi.dynamicImportSettled();
          held.resolve(false);
        });
        const expected =
          outcome === "unavailable"
            ? { ok: false, code: "unavailable" }
            : { ok: true, focus: "preserved" };
        expect(await first).toEqual(expected);
        const status = navigationStatus(f);
        const text =
          outcome === "unavailable"
            ? "Message could not be shown."
            : "Message shown. Following new messages is paused.";
        expect(status.textContent).toBe(text);
        const child = status.firstChild;
        expect(child).not.toBeNull();
        const second = f.navigate(target);
        await act(async () => {
          await Promise.resolve();
        });
        expect(await second).toEqual(expected);
        expect(navigationStatus(f)).toBe(status);
        expect(status.firstChild).not.toBe(child);
        expect(child!.isConnected).toBe(false);
        expect(status.textContent).toBe(text);
      });
    it("navigation-status-private", async () => {
      const f = await fixture(skin);
      const held = holdLoad(f);
      const result = f.navigate(destination("private-message-id"));
      await act(async () => {
        await vi.dynamicImportSettled();
        held.reject(new Error("private-body"));
      });
      await result;
      expect(navigationStatus(f)?.textContent).toBe(
        "Message could not be shown.",
      );
      expect(navigationStatus(f)?.textContent).not.toMatch(/private-/);
    });
    for (const event of ["input", "beforeinput", "compositionstart"] as const)
      for (const phase of ["before", "after"] as const)
        it(`navigation-status: ${event} ${phase} settlement`, async () => {
          const f = await fixture(skin);
          const source = screen.getByRole("textbox", { name: "Host input" });
          act(() => source.focus());
          const held = holdLoad(f);
          const result = f.navigate(destination("older"));
          await act(async () => {
            await vi.dynamicImportSettled();
          });
          const status = navigationStatus(f);
          if (phase === "after") {
            await act(async () => {
              held.resolve(false);
              await result;
            });
            expect(status.textContent).toBe("Message could not be shown.");
          }
          const child = status.firstChild;
          const writes = vi.fn();
          const observer = new MutationObserver(writes);
          observer.observe(status, {
            childList: true,
            subtree: true,
            characterData: true,
          });
          speechObservers.add(observer);
          fireEvent(source, new Event(event, { bubbles: true }));
          if (phase === "before") {
            expect(await result).toEqual({ ok: false, code: "interrupted" });
            await act(async () => {
              await Promise.resolve();
            });
            expect(status.textContent).toBe("");
            writes.mockClear();
          }
          await act(async () => {
            held.resolve(false);
            await Promise.resolve();
            vi.advanceTimersByTime(1000);
          });
          expect(await result).toEqual({
            ok: false,
            code: phase === "after" ? "unavailable" : "interrupted",
          });
          expect(status.textContent).toBe(
            phase === "after" ? "Message could not be shown." : "",
          );
          expect(writes).not.toHaveBeenCalled();
          if (phase === "after") expect(status.firstChild).toBe(child);
          expect(document.activeElement).toBe(source);
        });
    for (const retirement of [
      "supersede",
      "visit",
      "replace",
      "dispose",
    ] as const)
      it(`navigation-status: clears on ${retirement}`, async () => {
        const f = await fixture(skin);
        const result = f.navigate();
        await act(async () => {
          await vi.dynamicImportSettled();
        });
        expect(await result).toEqual({ ok: true, focus: "preserved" });
        const status = navigationStatus(f);
        expect(status.textContent).toBe(
          "Message shown. Following new messages is paused.",
        );
        if (retirement === "supersede")
          fireEvent.click(
            latestRegion().getByRole("button", { name: /^Back to latest/ }),
          );
        if (retirement === "dispose") act(() => f.client.dispose());
        if (retirement === "visit")
          await act(async () => {
            await f.client.switchConversation("other");
          });
        if (retirement === "replace") {
          const next = createWaypointClient(config({ conversationId: "a" }));
          clients.add(next);
          await next.ready;
          f.view.rerender(f.tree(next));
        }
        expect(navigationStatus(f)).toBe(status);
        expect(status.textContent).toBe("");
      });
    for (const retirement of ["supersede", "dispose"] as const)
      it(`navigation-status: ${retirement} before failure stays silent`, async () => {
        const f = await fixture(skin);
        const held = holdLoad(f);
        const result = f.navigate(destination("older"));
        await act(async () => {
          await vi.dynamicImportSettled();
        });
        if (retirement === "dispose") act(() => f.client.dispose());
        else
          fireEvent.click(
            latestRegion().getByRole("button", { name: /^Back to latest/ }),
          );
        expect(await result).toEqual({
          ok: false,
          code: retirement === "dispose" ? "disposed" : "superseded",
        });
        expect(navigationStatus(f).textContent).toBe("");
        const speech = recordNavigationSpeech(f);
        await act(async () => {
          held.resolve(false);
          await Promise.resolve();
          vi.advanceTimersByTime(1000);
        });
        expect(navigationStatus(f).textContent).toBe("");
        expect(speech).toEqual([]);
      });
    for (const focus of ["preserve", "message"] as const) {
      it(`already-focused: ${focus}`, async () => {
        const f = await fixture(skin);
        const article = f.article("m2")!;
        act(() => article.focus());
        const move = vi.spyOn(article, "focus");
        expect(await f.navigate(destination(), { focus })).toEqual({
          ok: true,
          focus: focus === "message" ? "message" : "preserved",
        });
        expect(document.activeElement).toBe(article);
        expect(move).not.toHaveBeenCalled();
        expect(f.box.scrollTop).toBe(100);
      });
      it(`already-focused-tall-article: ${focus}`, async () => {
        const f = await fixture(
          skin,
          false,
          false,
          rows().map((row) =>
            row.id === "m2"
              ? { ...row, content: "[Details](https://example.test/details)" }
              : row,
          ),
        );
        geometry.heights.set("m2", 1000);
        const link = f.article("m2")!.querySelector<HTMLAnchorElement>("a")!;
        act(() => {
          geometry.scrollTo(800);
          link.focus();
        });
        tick();
        expect((await f.navigate(destination(), { focus })).ok).toBe(true);
        expect(document.activeElement).toBe(link);
        expect(f.box.scrollTop).toBe(800);
      });
      it(`preserve-other-article-focus: ${focus}`, async () => {
        const f = await fixture(skin);
        const other = f.article("m9")!;
        act(() => other.focus());
        const top = f.box.scrollTop;
        const result = await f.navigate(destination(), { focus });
        if (focus === "preserve") {
          expect(result).toEqual({ ok: false, code: "interrupted" });
          expect(f.box.scrollTop).toBe(top);
          expect(document.activeElement).toBe(other);
        } else expect(result).toEqual({ ok: true, focus: "message" });
      });
      for (const edit of ["input", "composition"] as const)
        for (const source of ["host", "composer"] as const)
          it(`${edit === "input" ? "typing-during-navigation" : "composition-during-navigation"}: ${focus}, ${source}`, async () => {
            const f = await fixture(skin);
            const target =
              source === "host"
                ? screen.getByRole("textbox", { name: "Host input" })
                : f.box.closest(".waypoint")!.querySelector("textarea")!;
            act(() => target.focus());
            const held = holdLoad(f);
            const result = f.navigate(destination("older"), { focus });
            if (edit === "input")
              fireEvent.input(target, { target: { value: "reader edit" } });
            else fireEvent.compositionStart(target);
            expect(await result).toEqual({ ok: false, code: "interrupted" });
            act(() => held.resolve(false));
            await settle();
            expect(document.activeElement).toBe(target);
          });
    }
    it("preserve-other-article-focus: co-visible", async () => {
      const f = await fixture(skin);
      const source = f.article("m3")!;
      act(() => source.focus());
      expect(await f.navigate()).toEqual({ ok: true, focus: "preserved" });
      expect(document.activeElement).toBe(source);
      expect(f.box.scrollTop).toBe(100);
    });
    it("focus-refusal-after-position", async () => {
      const f = await fixture(skin);
      vi.spyOn(f.article("m2")!, "focus").mockImplementation(() => {});
      expect(await f.navigate(destination(), { focus: "message" })).toEqual({
        ok: false,
        code: "unavailable",
      });
      expect(f.box.scrollTop).toBe(100);
      expect(document.activeElement).toBe(f.host);
    });
    it("focus-refusal-after-position: removed target", async () => {
      const f = await fixture(skin);
      const article = f.article("m2")!;
      vi.spyOn(article, "focus").mockImplementation(() => article.remove());
      const done = vi.fn();
      const result = f.navigate(destination(), { focus: "message" });
      void result.then(done);
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(await result).toEqual({ ok: false, code: "unavailable" });
      expect(done).toHaveBeenCalledExactlyOnceWith({
        ok: false,
        code: "unavailable",
      });
      expect(article.isConnected).toBe(false);
      expect(f.box.scrollTop).toBe(100);
      expect(document.activeElement).toBe(f.host);
    });
    for (const event of ["focus", "away-back", "window"])
      it(`focus-epoch: ${event}`, async () => {
        const f = await fixture(skin);
        const held = holdLoad(f);
        const result = f.navigate(destination("older"), { focus: "message" });
        act(() => {
          if (event === "window") window.dispatchEvent(new Event("blur"));
          else {
            screen.getByRole("textbox", { name: "Host input" }).focus();
            if (event === "away-back") f.host.focus();
          }
        });
        expect(await result).toEqual({ ok: false, code: "interrupted" });
        act(() => held.resolve(true));
        await settle();
        expect(document.activeElement).not.toBe(f.article("m2"));
      });
    it("reveal-commit", async () => {
      const f = await fixture(skin);
      const article = f.article("m2")!;
      article.addEventListener(
        "focus",
        () => {
          f.host.focus();
          article.focus();
        },
        { once: true },
      );
      expect(await f.navigate(destination(), { focus: "message" })).toEqual({
        ok: false,
        code: "interrupted",
      });
    });
    it("ongoing-gesture", async () => {
      const f = await fixture(skin);
      fireEvent.pointerDown(f.box);
      expect(await f.navigate()).toEqual({ ok: false, code: "interrupted" });
      fireEvent.wheel(f.box);
      fireEvent.pointerUp(document);
      expect(await f.navigate()).toEqual({ ok: false, code: "interrupted" });
      act(() => vi.advanceTimersByTime(151));
      expect((await f.navigate()).ok).toBe(true);
    });
    it("activation-sequence-provenance", async () => {
      const f = await fixture(skin);
      const button = document.createElement("button");
      button.textContent = "Host action";
      f.article("m10")!.append(button);
      let result!: Promise<MessageNavigationResult>;
      button.addEventListener("click", () => {
        result = f.ref.current!.navigateToMessage(destination(), {
          focus: "message",
        });
      });
      act(() => {
        button.focus();
        fireEvent.pointerDown(button);
        fireEvent.pointerUp(button);
        fireEvent.click(button);
      });
      expect(await result).toEqual({ ok: true, focus: "message" });
    });
    it("article-semantics", async () => {
      const f = await fixture(skin);
      await f.navigate(destination(), { focus: "message" });
      const article = f.article("m2")!;
      expect(article.tagName).toBe("ARTICLE");
      expect(article.getAttribute("aria-label")).toBe("Assistant");
      expect(article.getAttribute("aria-posinset")).toBe("2");
      expect(article.getAttribute("aria-setsize")).toBe("10");
      expect(document.activeElement).toBe(article);
    });
    it.each([false, true])("missing-article: windowed=%s", async (windowed) => {
      const f = await fixture(skin, windowed);
      f.article("m2")!.remove();
      const result = f.navigate(destination(), { timeoutMs: 10 });
      await settle();
      act(() => vi.advanceTimersByTime(10));
      expect(await result).toEqual({ ok: false, code: "unavailable" });
    });
  });

for (const skin of skins)
  describe(`${skin}, destinations and interleavings`, () => {
    it("destination-exact-ids", async () => {
      const ids = [" m ", "M", "m", "é", "é", "m/?:#%🧭", "\t"];
      const f = await fixture(
        skin,
        false,
        false,
        ids.map((id) => message(id)),
      );
      for (const id of ids) {
        const result = f.navigate(destination(id), { focus: "message" });
        await act(async () => {
          await import("../../src/react/message-navigation");
        });
        expect(await result).toEqual({ ok: true, focus: "message" });
        expect(document.activeElement?.getAttribute("data-message-id")).toBe(
          id,
        );
      }
    });
    it("destination-extra-members", async () => {
      const f = await fixture(skin);
      expect(
        await f.navigate({
          ...destination(),
          ignored: { version: 99, messageId: "different" },
        }),
      ).toEqual({ ok: true, focus: "preserved" });
    });
    it("destination-json-roundtrip, remount-destination", async () => {
      const id = "é /:🧭 ";
      const f = await fixture(skin, false, false, [message(id)]);
      const saved = JSON.stringify(destination(id));
      const old = f.ref.current!;
      f.view.unmount();
      const ref = createRef<WaypointChatHandle>();
      render(
        <WaypointChat
          client={f.client}
          ref={ref}
          {...(skin === "antd" ? { primitives: antdPrimitives } : {})}
        />,
      );
      let result!: Promise<MessageNavigationResult>;
      act(() => {
        result = ref.current!.navigateToMessage(
          JSON.parse(saved) as MessageDestination,
          { focus: "message" },
        );
      });
      expect(await result).toEqual({ ok: true, focus: "message" });
      expect(document.activeElement?.getAttribute("data-message-id")).toBe(id);
      expect(
        await old.navigateToMessage(JSON.parse(saved) as MessageDestination),
      ).toEqual({ ok: false, code: "detached" });
    });
    it("destination-account-scope", async () => {
      const saved = new Map([["server-a/account-a", destination("private")]]);
      const current = "server-a/account-b";
      expect(saved.get(current)).toBeUndefined();
      const f = await fixture(skin);
      expect(await f.navigate(saved.get("server-a/account-a"))).toEqual({
        ok: false,
        code: "unavailable",
      });
      expect(f.article("private")).toBeUndefined();
    });
    it("host-route-ownership", async () => {
      const f = await fixture(skin);
      const url = location.href;
      const length = history.length;
      await f.navigate();
      expect(location.href).toBe(url);
      expect(history.length).toBe(length);
    });
    it("concurrent-chat-destination", async () => {
      const f = await fixture(skin);
      const other = createRef<WaypointChatHandle>();
      const second = render(
        <WaypointChat
          ref={other}
          client={f.client}
          {...(skin === "antd" ? { primitives: antdPrimitives } : {})}
        />,
      );
      await settle();
      const box =
        second.container.querySelector<HTMLElement>(".wp-transcript")!;
      expect(await f.navigate()).toEqual({ ok: true, focus: "preserved" });
      let result!: Promise<MessageNavigationResult>;
      act(() => {
        result = other.current!.navigateToMessage(destination());
      });
      expect(await result).toEqual({ ok: true, focus: "preserved" });
      expect(box.scrollTop).toBe(100);
      expect(f.box.scrollTop).toBe(100);
      expect(box.querySelector('[data-message-id="m2"]')!.id).not.toBe(
        f.article("m2")!.id,
      );
    });
    it("navigation-composition", async () => {
      const f = await fixture(skin);
      const load = vi.spyOn(f.client, "loadMessage"),
        switchTo = vi.spyOn(f.client, "switchConversation"),
        select = vi.spyOn(f.client, "selectVersion");
      await f.navigate(destination(), { focus: "message" });
      expect(load).not.toHaveBeenCalled();
      expect(switchTo).not.toHaveBeenCalled();
      expect(select).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(f.article("m2"));
      expect(f.article("m2")!.querySelector("article")).toBeNull();
    });
    it("navigation-problem-reporting", async () => {
      const f = await fixture(skin);
      const problems: string[] = [];
      const unsubscribe = f.client.on((event) => {
        if (event.type === "problem") problems.push(event.problemId);
      });
      expect(await f.navigate(destination("missing"))).toEqual({
        ok: false,
        code: "unavailable",
      });
      expect(problems).toEqual(["conversation-read"]);
      unsubscribe();
    });
    it("inaccessible-target", async () => {
      const f = await fixture(skin);
      await f.update(rows().filter((row) => row.id !== "m2"));
      const top = f.box.scrollTop;
      expect(await f.navigate()).toEqual({ ok: false, code: "unavailable" });
      expect(f.box.scrollTop).toBe(top);
      expect(document.activeElement).toBe(f.host);
    });
    it("cancel-preserves-loaded-data", async () => {
      const f = await fixture(skin);
      const held = holdLoad(f),
        controller = new AbortController();
      const result = f.navigate(destination("older"), {
        signal: controller.signal,
      });
      act(() => controller.abort());
      expect(await result).toEqual({ ok: false, code: "cancelled" });
      await f.update([message("older"), ...rows()]);
      act(() => held.resolve(true));
      await settle();
      expect(f.client.getSnapshot().conversation!.messages[0]!.id).toBe(
        "older",
      );
      expect(document.activeElement).toBe(f.host);
      expect(f.box.scrollTop).not.toBe(0);
    });
    for (const name of ["reverse-failure", "stale-completion"])
      it(name, async () => {
        const f = await fixture(skin);
        const held = holdLoad(f);
        const done = vi.fn();
        const first = f.navigate(destination("older"));
        void first.then(done);
        await act(async () => {
          await vi.dynamicImportSettled();
        });
        expect(held.load).toHaveBeenCalledExactlyOnceWith("older");
        expect(done).not.toHaveBeenCalled();
        expect((await f.navigate(destination("m3"))).ok).toBe(true);
        expect(done).toHaveBeenCalledExactlyOnceWith({
          ok: false,
          code: "superseded",
        });
        const speech = navigationStatus(f).textContent;
        act(() => held.reject(new Error("obsolete")));
        await settle();
        expect(await first).toEqual({ ok: false, code: "superseded" });
        expect(f.box.scrollTop).toBe(200);
        expect(navigationStatus(f).textContent).toBe(speech);
      });
    it("settled-is-final", async () => {
      const f = await fixture(skin);
      const controller = new AbortController();
      const settled = vi.fn();
      const result = f.navigate(destination(), { signal: controller.signal });
      void result.then(settled);
      await result;
      const speech = navigationStatus(f).textContent;
      const top = f.box.scrollTop;
      act(() => {
        controller.abort();
        vi.advanceTimersByTime(60000);
      });
      await settle();
      expect(settled).toHaveBeenCalledOnce();
      expect(f.box.scrollTop).toBe(top);
      expect(navigationStatus(f).textContent).toBe(speech);
    });
    it("navigation-no-retry", async () => {
      const f = await fixture(skin);
      const held = holdLoad(f);
      const result = f.navigate(destination("older"));
      act(() => held.resolve(false));
      await settle();
      await result;
      act(() => vi.advanceTimersByTime(60000));
      expect(held.load).toHaveBeenCalledOnce();
      await f.navigate(destination("older"));
      expect(held.load).toHaveBeenCalledTimes(2);
    });
    it("latest-load-race", async () => {
      const f = await fixture(skin);
      const held = holdLoad(f);
      const done = vi.fn();
      const result = f.navigate(destination("older"));
      void result.then(done);
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(held.load).toHaveBeenCalledExactlyOnceWith("older");
      expect(done).not.toHaveBeenCalled();
      fireEvent.click(
        latestRegion().getByRole("button", { name: /^Back to latest/ }),
      );
      await settle();
      expect(done).toHaveBeenCalledExactlyOnceWith({
        ok: false,
        code: "superseded",
      });
      await f.update([message("older"), ...rows()]);
      act(() => held.resolve(true));
      await settle();
      expect(await result).toEqual({ ok: false, code: "superseded" });
      expect(geometry.end()).toBe(0);
      expect(
        latestRegion().queryByRole("button", { name: /^Back to latest/ }),
      ).toBeNull();
    });
    it("focus-return-race", async () => {
      const f = await fixture(skin);
      const held = holdLoad(f);
      const done = vi.fn();
      const result = f.navigate(destination("older"), { focus: "message" });
      void result.then(done);
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(held.load).toHaveBeenCalledExactlyOnceWith("older");
      expect(done).not.toHaveBeenCalled();
      act(() => {
        screen.getByRole("textbox", { name: "Host input" }).focus();
        f.host.focus();
      });
      await settle();
      expect(done).toHaveBeenCalledExactlyOnceWith({
        ok: false,
        code: "interrupted",
      });
      expect(await result).toEqual({ ok: false, code: "interrupted" });
      act(() => held.resolve(true));
      await settle();
      expect(document.activeElement).toBe(f.host);
    });
    it("modal-during-load", async () => {
      const f = await fixture(skin);
      const held = holdLoad(f);
      const result = f.navigate(destination("older"));
      const modal = document.createElement("div");
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      document.body.append(modal);
      await settle();
      expect(await result).toEqual({ ok: false, code: "interrupted" });
      modal.remove();
      act(() => held.resolve(false));
      await settle();
    });
    it("reader-returns-latest", async () => {
      const f = await fixture(skin);
      await f.navigate();
      act(() => geometry.user("wheel", 10000));
      tick();
      expect(geometry.end()).toBe(0);
      expect(
        latestRegion().queryByRole("button", { name: /^Back to latest/ }),
      ).toBeNull();
    });
    it("removed-after-success", async () => {
      const f = await fixture(skin);
      const result = await f.navigate(destination(), { focus: "message" });
      await f.update(rows().filter((row) => row.id !== "m2"));
      expect(result).toEqual({ ok: true, focus: "message" });
      expect(document.activeElement).toBe(f.article("m3"));
    });
    it("reveal-window", async () => {
      const f = await fixture(skin, true, false, rows(40));
      expect(f.article("m2")).toBeUndefined();
      const top = f.box.scrollTop;
      let result!: Promise<MessageNavigationResult>;
      act(() => {
        result = f.ref.current!.navigateToMessage(destination());
        expect(f.article("m2")).toBeUndefined();
        expect(f.box.scrollTop).toBe(top);
      });
      expect(await result).toEqual({ ok: true, focus: "preserved" });
      expect(f.article("m2")).toBeDefined();
      expect(f.box.scrollTop).toBe(100);
    });
    for (const empty of [false, true])
      it(
        empty ? "empty-while-revealing" : "removed-before-commit",
        async () => {
          const f = await fixture(skin, true, false, rows(40));
          let result!: Promise<MessageNavigationResult>;
          await act(async () => {
            result = f.ref.current!.navigateToMessage(destination());
            await f.update(
              empty ? [] : rows(40).filter((row) => row.id !== "m2"),
            );
          });
          expect(await result).toEqual({ ok: false, code: "unavailable" });
          const status = navigationStatus(f).textContent;
          await f.update(rows(40));
          expect(f.box.scrollTop).not.toBe(100);
          expect(navigationStatus(f).textContent).toBe(status);
          expect(document.activeElement).toBe(f.host);
        },
      );
    it("stale-article", async () => {
      const f = await fixture(skin);
      const held = holdLoad(f);
      let result: Promise<MessageNavigationResult> | undefined;
      let stale = false;
      const unsubscribe = f.client.subscribe(() => {
        if (
          !result &&
          !f.client
            .getSnapshot()
            .conversation!.messages.some((row) => row.id === "m2")
        ) {
          stale = !!f.article("m2");
          result = f.ref.current!.navigateToMessage(destination());
        }
      });
      await f.update(rows().filter((row) => row.id !== "m2"));
      unsubscribe();
      expect(stale).toBe(true);
      expect(held.load).toHaveBeenCalledOnce();
      const done = vi.fn();
      void result!.then(done);
      await settle();
      expect(done).not.toHaveBeenCalled();
      act(() => held.resolve(false));
      await settle();
      expect(await result).toEqual({ ok: false, code: "unavailable" });
    });
    for (const phase of [
      "not-started",
      "cancelled",
      "timeout",
      "unavailable",
      "completed",
    ] as const)
      it(`inactive-navigation-writers: ${phase}`, async () => {
        const f = await fixture(skin);
        const speech = recordNavigationSpeech(f);
        const done = vi.fn();
        let held: ReturnType<typeof holdLoad> | undefined;
        if (phase === "completed") {
          const result = f.navigate();
          void result.then(done);
          await result;
          fireEvent.click(
            latestRegion().getByRole("button", { name: /^Back to latest/ }),
          );
        } else if (phase !== "not-started") {
          held = holdLoad(f);
          const controller = new AbortController();
          const result = f.navigate(destination("older"), {
            signal: controller.signal,
            timeoutMs: 1,
          });
          void result.then(done);
          if (phase === "cancelled") act(() => controller.abort());
          if (phase === "timeout") act(() => vi.advanceTimersByTime(1));
          if (phase === "unavailable") act(() => held!.resolve(false));
          await settle();
          await result;
          held.load.mockRestore();
        }
        await settle();
        const settled = phase === "not-started" ? 0 : 1;
        expect(done).toHaveBeenCalledTimes(settled);
        const initialSpeech = [...speech];
        const initialStatus = navigationStatus(f).textContent;
        const load = vi.spyOn(f.client, "loadMessage");
        await f.update([]);
        const updated = rows(12).map((row) =>
          row.id === "m3"
            ? { ...row, role: "user" as const }
            : row.id === "m4"
              ? { ...row, versionIndex: 1, versionCount: 2 }
              : row,
        );
        await f.update(updated);
        expect(geometry.end()).toBe(0);
        expect(
          latestRegion().queryByRole("button", { name: /^Back to latest/ }),
        ).toBeNull();
        const input = screen.getByRole("textbox", { name: "Host input" });
        act(() => input.focus());
        fireEvent.compositionStart(input);
        fireEvent.input(input, { target: { value: "reader" } });
        fireEvent.compositionEnd(input);
        await f.replace("edit", "m3", "Edited message");
        expect(f.article("m3")?.textContent).toContain("Edited message");
        await f.replace("regenerate", "m2", "Updated message");
        expect(f.article("m2")?.textContent).toContain("Updated message");
        await f.replace("select", "m4", "Selected version");
        expect(f.article("m4")?.textContent).toContain("Selected version");
        await f.update(
          f.client
            .getSnapshot()
            .conversation!.messages.filter((row) => row.id !== "m2"),
        );
        expect(f.article("m2")).toBeUndefined();
        expect(document.activeElement).toBe(input);
        expect(geometry.end()).toBe(0);
        expect(
          latestRegion().queryByRole("button", { name: /^Back to latest/ }),
        ).toBeNull();
        expect(load).not.toHaveBeenCalled();
        if (held) {
          act(() => held!.resolve(true));
          await settle();
        }
        await settle();
        expect(document.activeElement).toBe(input);
        expect(geometry.end()).toBe(0);
        expect(speech).toEqual(initialSpeech);
        expect(navigationStatus(f).textContent).toBe(initialStatus);
        expect(done).toHaveBeenCalledTimes(settled);
      });
  });

for (const skin of skins)
  for (const windowed of [false, true])
    for (const focus of ["preserve", "message"] as const)
      describe(`${skin}, windowed=${windowed}, state branches, focus=${focus}`, () => {
        for (const [action, start] of [
          ["reader", "host"],
          ["shortcut", "host"],
          ["button", "host"],
          ["button", "composer"],
          ["focus", "host"],
        ] as const)
          for (const phase of ["pending", "completed"] as const)
            it(`${
              action === "reader"
                ? "reader-returns-latest"
                : action === "focus"
                  ? "focus without a press"
                  : `latest-wins: ${action}${
                      start === "composer" ? " from the composer" : ""
                    }`
            }: ${phase}`, async () => {
              const queued = holdReveals(
                (id) => phase === "completed" && id === "m36",
              );
              const f = await fixture(skin, windowed, false, rows(40));
              act(() => {
                geometry.user("wheel", -200);
                vi.advanceTimersByTime(151);
                if (action === "shortcut") f.box.focus();
                if (start === "composer")
                  f.box
                    .closest(".waypoint")!
                    .querySelector("textarea")!
                    .focus();
              });
              expect(geometry.end()).toBeGreaterThan(0);
              const held = phase === "pending" ? holdLoad(f) : undefined;
              const done = vi.fn();
              const speech = recordNavigationSpeech(f);
              const result = f.navigate(
                destination(phase === "pending" ? "older" : "m36"),
                { focus },
              );
              void result.then(done);
              await act(async () => {
                await vi.dynamicImportSettled();
              });
              await settle();
              if (held) {
                expect(held.load).toHaveBeenCalledExactlyOnceWith("older");
                expect(done).not.toHaveBeenCalled();
              } else {
                expect(queued).toHaveLength(1);
                expect(queued[0]).toMatchObject({ mounted: true, windowed });
                expect(done).not.toHaveBeenCalled();
                act(() => queued[0]!.run());
                await settle();
                expect(queued).toHaveLength(2);
                expect(done).not.toHaveBeenCalled();
                act(() => queued[1]!.run());
                await settle();
                expect(await result).toEqual({
                  ok: true,
                  focus: focus === "message" ? "message" : "preserved",
                });
                expect(done).toHaveBeenCalledTimes(1);
              }
              const readerFocus = document.activeElement;
              const previousStatus = navigationStatus(f).textContent;
              if (action === "reader") act(() => geometry.user("wheel", 10000));
              else if (action === "button") {
                const button = latestRegion().getByRole("button", {
                  name: /^Back to latest/,
                });
                // A pointer press in the browser's order: pointerdown,
                // mousedown, the one focus change it makes (out of the
                // control that had it, into the button), pointerup,
                // mouseup, then the activation.
                act(() => {
                  fireEvent.pointerDown(button);
                  fireEvent.mouseDown(button);
                  button.focus();
                  fireEvent.pointerUp(button);
                  fireEvent.mouseUp(button);
                });
                fireEvent.click(button);
              } else if (action === "focus") {
                const button = latestRegion().getByRole("button", {
                  name: /^Back to latest/,
                });
                // Focus reached the button without a press: the reader's
                // own move, then its activation.
                act(() => button.focus());
                fireEvent.click(button);
              } else
                fireEvent.keyDown(f.box, { key: "ArrowDown", ctrlKey: true });
              await settle();
              if (held) {
                expect(done).toHaveBeenCalledExactlyOnceWith({
                  ok: false,
                  // A press decides by its result; focus without a press is
                  // the reader's own move already.
                  code:
                    action === "shortcut" || action === "button"
                      ? "superseded"
                      : "interrupted",
                });
                expect(navigationStatus(f).textContent).toBe("");
              } else {
                expect(done).toHaveBeenCalledTimes(1);
                // Following has resumed, so the sentence saying it is
                // paused is no longer true: the shortcut and the button
                // both clear the finished navigation's status.
                expect(navigationStatus(f).textContent).toBe(
                  action === "reader" ? previousStatus : "",
                );
              }
              expect(geometry.end()).toBe(0);
              expect(
                latestRegion().queryByRole("button", {
                  name: /^Back to latest/,
                }),
              ).toBeNull();
              // The button and its key both move the focus to the transcript.
              const expectedFocus = action === "reader" ? readerFocus : f.box;
              expect(document.activeElement).toBe(expectedFocus);
              const status = navigationStatus(f).textContent;
              const said = [...speech];
              if (held) {
                await f.update([message("older"), ...rows(40)]);
                const positioned = geometry.behaviors.length;
                act(() => held.resolve(true));
                await settle();
                expect(geometry.behaviors).toHaveLength(positioned);
              } else {
                expect(f.article("m36")?.isConnected).toBe(true);
                const positioned = geometry.behaviors.length;
                for (let attempt = 0; attempt < 2; attempt++) {
                  act(() => queued[0]!.run());
                  await settle();
                  expect(geometry.behaviors).toHaveLength(positioned);
                  expect(geometry.end()).toBe(0);
                }
              }
              expect(done).toHaveBeenCalledTimes(1);
              expect(geometry.end()).toBe(0);
              expect(document.activeElement).toBe(expectedFocus);
              expect(navigationStatus(f).textContent).toBe(status);
              expect(speech).toEqual(said);
              expect(
                latestRegion().queryByRole("button", {
                  name: /^Back to latest/,
                }),
              ).toBeNull();
            });
        for (const goes of ["elsewhere", "nowhere"] as const)
          it(`a press whose focus goes ${goes} interrupts at that moment`, async () => {
            const f = await fixture(skin, windowed, false, rows(40));
            const held = holdLoad(f);
            const done = vi.fn();
            const result = f.navigate(destination("older"), { focus });
            void result.then(done);
            await act(async () => {
              await vi.dynamicImportSettled();
            });
            await settle();
            const button = latestRegion().getByRole("button", {
              name: /^Back to latest/,
            });
            // The press begins and gives the button its focus.
            act(() => {
              fireEvent.pointerDown(button);
              fireEvent.mouseDown(button);
              button.focus();
            });
            expect(done).not.toHaveBeenCalled();
            // Then the focus leaves the button: for another control, or
            // for nowhere at all.
            act(() => {
              if (goes === "elsewhere") f.host.focus();
              else button.blur();
            });
            await settle();
            expect(done).toHaveBeenCalledExactlyOnceWith({
              ok: false,
              code: "interrupted",
            });
            act(() => held.resolve(false));
            await settle();
          });
        it("a press released with a non-primary button ends unresolved", async () => {
          const f = await fixture(skin, windowed, false, rows(40));
          const held = holdLoad(f);
          const done = vi.fn();
          const result = f.navigate(destination("older"), { focus });
          void result.then(done);
          await act(async () => {
            await vi.dynamicImportSettled();
          });
          await settle();
          const button = latestRegion().getByRole("button", {
            name: /^Back to latest/,
          });
          // The press gives the button its focus; the release comes from a
          // non-primary button, which cannot activate it.
          act(() => {
            fireEvent.pointerDown(button);
            fireEvent.mouseDown(button);
            button.focus();
            fireEvent.pointerUp(button);
            fireEvent.mouseUp(button, { button: 2 });
          });
          await settle();
          expect(done).toHaveBeenCalledExactlyOnceWith({
            ok: false,
            code: "interrupted",
          });
          expect(document.activeElement).toBe(button);
          act(() => held.resolve(false));
          await settle();
        });
        it("a click-less press does not exempt a later press-less focus", async () => {
          const f = await fixture(skin, windowed, false, rows(40));
          const heldA = holdLoad(f);
          const doneA = vi.fn();
          void f
            .navigate(destination("older"), { focus: "preserve" })
            .then(doneA);
          await act(async () => {
            await vi.dynamicImportSettled();
          });
          await settle();
          const button = latestRegion().getByRole("button", {
            name: /^Back to latest/,
          });
          // A primary press whose click never arrives: the release is
          // script-dispatched (fireEvent), which generates no click.
          act(() => {
            fireEvent.pointerDown(button);
            fireEvent.mouseDown(button);
            button.focus();
            fireEvent.pointerUp(button);
            fireEvent.mouseUp(button);
          });
          await settle();
          act(() => heldA.resolve(false));
          await settle();
          act(() => f.host.focus());
          await settle();
          const heldB = holdLoad(f);
          const doneB = vi.fn();
          void f
            .navigate(destination("older"), { focus: "preserve" })
            .then(doneB);
          await act(async () => {
            await vi.dynamicImportSettled();
          });
          await settle();
          expect(doneB).not.toHaveBeenCalled();
          // Focus reaches the button with no press: the reader's own move,
          // which the retired press may not exempt.
          act(() => button.focus());
          await settle();
          expect(doneB).toHaveBeenCalledExactlyOnceWith({
            ok: false,
            code: "interrupted",
          });
          act(() => heldB.resolve(false));
          await settle();
        });
        it("a click-less press interrupts when the load resolves with focus on the button", async () => {
          const f = await fixture(skin, windowed, false, rows(40));
          const held = holdLoad(f);
          const done = vi.fn();
          const result = f.navigate(destination("older"), {
            focus: "preserve",
          });
          void result.then(done);
          await act(async () => {
            await vi.dynamicImportSettled();
          });
          await settle();
          const button = latestRegion().getByRole("button", {
            name: /^Back to latest/,
          });
          // The primary press ends on the button; no click ever arrives,
          // and the focus stays on the button.
          act(() => {
            fireEvent.pointerDown(button);
            fireEvent.mouseDown(button);
            button.focus();
            fireEvent.pointerUp(button);
            fireEvent.mouseUp(button);
          });
          await settle();
          act(() => held.resolve(true));
          await settle();
          expect(await result).toEqual({ ok: false, code: "interrupted" });
        });
        it("a press on the region padding exempts nothing", async () => {
          const f = await fixture(skin, windowed, false, rows(40));
          const held = holdLoad(f);
          const done = vi.fn();
          void f
            .navigate(destination("older"), { focus: "preserve" })
            .then(done);
          await act(async () => {
            await vi.dynamicImportSettled();
          });
          await settle();
          const region = f.box
            .closest(".waypoint")!
            .querySelector<HTMLElement>("[data-back-to-latest]")!;
          const button = latestRegion().getByRole("button", {
            name: /^Back to latest/,
          });
          // The press lands on the region, not on a button: it exempts no
          // focus, so a focus into the region is still the reader's move.
          act(() => {
            fireEvent.mouseDown(region);
            button.focus();
          });
          await settle();
          expect(done).toHaveBeenCalledExactlyOnceWith({
            ok: false,
            code: "interrupted",
          });
          act(() => {
            fireEvent.mouseUp(region);
            held.resolve(false);
          });
          await settle();
        });
        it("a click-less release interrupts at that moment, before the deadline", async () => {
          // Repeated so a race between the retire and the deadline shows.
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const f = await fixture("neutral", false, false, rows(40));
            // Warm the lazy navigation chunk so the measured call admits
            // with no chunk-load observation afterwards.
            const warm = holdLoad(f);
            const warmResult = f.navigate(destination("older"), {
              focus: "preserve",
            });
            await act(async () => {
              await vi.dynamicImportSettled();
            });
            await settle();
            warm.resolve(false);
            await warmResult;
            await settle();
            warm.load.mockRestore();
            // The measured call: chunk cached, loader held, and a deadline
            // the retire task (setTimeout 0) beats when timers advance.
            const held = holdLoad(f);
            const speech = recordNavigationSpeech(f);
            const result = f.navigate(destination("older"), {
              focus: "preserve",
              timeoutMs: 300,
            });
            await act(async () => {
              await vi.dynamicImportSettled();
            });
            await settle();
            const button = latestRegion().getByRole("button", {
              name: /^Back to latest/,
            });
            // A primary release on the button, no click, and no mutation
            // afterwards: the press must interrupt now, silently, instead
            // of leaving the deadline guard to speak timeout.
            act(() => {
              fireEvent.pointerDown(button);
              fireEvent.mouseDown(button);
              button.focus();
              fireEvent.pointerUp(button);
              fireEvent.mouseUp(button);
            });
            // Let the retire task (setTimeout 0, queued from the mouseup)
            // run as timers advance, then fire the deadline if the
            // navigation is still pending: it must already have
            // interrupted, not wait for the deadline to speak timeout.
            await settle();
            await act(async () => {
              vi.advanceTimersByTime(300);
            });
            expect(await result).toEqual({ ok: false, code: "interrupted" });
            expect(speech.some((text) => text.includes("timed out"))).toBe(
              false,
            );
            held.resolve(false);
            await settle();
            f.view.unmount();
          }
        });
        for (const terminal of ["timeout", "abort"] as const)
          it(`navigation-timeout: early callback then ${terminal}`, async () => {
            const f = await fixture(skin, windowed, false, rows(40));
            const held = holdLoad(f);
            const caller = new AbortController();
            const done = vi.fn();
            const timers = vi.spyOn(globalThis, "setTimeout");
            const cleared = vi.spyOn(globalThis, "clearTimeout");
            try {
              const result = f.navigate(destination("older"), {
                focus,
                signal: caller.signal,
                timeoutMs: 10,
              });
              void result.then(done);
              await act(async () => {
                await vi.dynamicImportSettled();
              });
              await settle();
              expect(held.load).toHaveBeenCalledExactlyOnceWith("older");
              expect(done).not.toHaveBeenCalled();
              const firstIndex = timers.mock.calls.findIndex(
                ([, delay]) => delay === 10,
              );
              expect(firstIndex).toBeGreaterThanOrEqual(0);
              const first = timers.mock.calls[firstIndex]![0];
              if (typeof first !== "function")
                throw new Error("Deadline callback is not callable");
              act(() => {
                clearTimeout(timers.mock.results[firstIndex]!.value);
                vi.advanceTimersByTime(9);
                first();
              });
              await settle();
              expect(done).not.toHaveBeenCalled();
              const replacementIndex = timers.mock.calls.findIndex(
                ([, delay]) => delay === 1,
              );
              expect(replacementIndex).toBeGreaterThanOrEqual(0);
              const replacement = timers.mock.calls[replacementIndex]![0];
              if (typeof replacement !== "function")
                throw new Error(
                  "Replacement deadline callback is not callable",
                );
              act(() => {
                if (terminal === "abort") caller.abort();
                else vi.advanceTimersByTime(1);
              });
              await settle();
              const expected = {
                ok: false,
                code: terminal === "abort" ? "cancelled" : "timeout",
              } as const;
              expect(done).toHaveBeenCalledExactlyOnceWith(expected);
              expect(await result).toEqual(expected);
              expect(cleared).toHaveBeenCalledWith(
                timers.mock.results[replacementIndex]!.value,
              );
              const armed = timers.mock.calls.length;
              act(() => {
                first();
                replacement();
              });
              await settle();
              expect(timers.mock.calls).toHaveLength(armed);
              expect(done).toHaveBeenCalledTimes(1);
            } finally {
              timers.mockRestore();
              cleared.mockRestore();
            }
          });
        for (const kind of ["hidden", "inert"] as const)
          it(`modal-during-load: ${kind}`, async () => {
            const f = await fixture(skin, windowed, false, rows(40));
            const held = holdLoad(f);
            const done = vi.fn();
            const result = f.navigate(destination("older"), { focus });
            void result.then(done);
            await act(async () => {
              await vi.dynamicImportSettled();
            });
            expect(held.load).toHaveBeenCalledExactlyOnceWith("older");
            expect(done).not.toHaveBeenCalled();
            const root = f.box.closest<HTMLElement>(".waypoint")!;
            if (kind === "hidden") root.style.display = "none";
            else root.setAttribute("inert", "");
            await settle();
            expect(done).toHaveBeenCalledExactlyOnceWith({
              ok: false,
              code: "interrupted",
            });
            expect(await result).toEqual({ ok: false, code: "interrupted" });
            root.style.display = "";
            root.removeAttribute("inert");
            await f.update([message("older"), ...rows(40)]);
            const positioned = geometry.behaviors.length;
            act(() => held.resolve(true));
            await settle();
            expect(done).toHaveBeenCalledTimes(1);
            expect(geometry.behaviors).toHaveLength(positioned);
            expect(document.activeElement).toBe(f.host);
            expect(navigationStatus(f).textContent).toBe("");
          });
      });

for (const skin of skins)
  for (const windowed of [false, true])
    describe(`${skin}, windowed=${windowed}, post-load lifecycle`, () => {
      let f: Awaited<ReturnType<typeof fixture>>;
      let queued: ReturnType<typeof holdReveals>;
      beforeEach(async () => {
        queued = holdReveals((id) => id === "older");
        f = await fixture(skin, windowed, false, rows(40));
        act(() => {
          geometry.user("wheel", -10000);
          vi.advanceTimersByTime(1000);
        });
        await settle();
        if (windowed) {
          expect(f.box.querySelector("[data-transcript-gap]")).not.toBeNull();
          expect(
            f.box.querySelectorAll("article[data-message-id]").length,
          ).toBeLessThan(40);
        }
      });
      for (const change of [
        "dispose",
        "replace",
        "reader",
        "live",
        "newer",
      ] as const)
        it(
          change === "newer"
            ? "load-newer-reveal"
            : change === "reader"
              ? "reveal-reader-race"
              : change === "live"
                ? "reveal-commit: queued live callback"
                : `load-lifecycle-race: load resolved before ${change}`,
          async () => {
            const held = holdLoad(f);
            const done = vi.fn();
            const speech = recordNavigationSpeech(f);
            const result = f.navigate(destination("older"), {
              focus: "message",
            });
            void result.then(done);
            await act(async () => {
              await vi.dynamicImportSettled();
            });
            expect(held.load).toHaveBeenCalledExactlyOnceWith("older");
            await f.update([message("older"), ...rows(40)]);
            expect(queued).toHaveLength(0);
            expect(done).not.toHaveBeenCalled();
            await act(async () => {
              held.resolve(true);
              await Promise.resolve();
            });
            await settle();
            expect(queued).toHaveLength(1);
            expect(queued[0]).toMatchObject({ mounted: true, windowed });
            expect(f.article("older")?.isConnected).toBe(true);
            expect(done).not.toHaveBeenCalled();
            expect(document.activeElement).toBe(f.host);
            const queuedSpeech = [...speech];
            if (change === "reader") act(() => fireEvent.wheel(f.box));
            if (change === "newer")
              expect(
                await f.navigate(destination("m40"), { focus: "message" }),
              ).toEqual({ ok: true, focus: "message" });
            if (change === "dispose") act(() => f.client.dispose());
            if (change === "replace") {
              const next = createWaypointClient(
                config({ conversationId: "a" }),
              );
              clients.add(next);
              await next.ready;
              f.view.rerender(f.tree(next));
            }
            if (change !== "live") {
              expect(await result).toEqual({
                ok: false,
                code:
                  change === "dispose"
                    ? "disposed"
                    : change === "newer"
                      ? "superseded"
                      : change === "reader"
                        ? "interrupted"
                        : "client-changed",
              });
              await settle();
              expect(done).toHaveBeenCalledTimes(1);
            }
            if (change === "reader") {
              expect(navigationStatus(f).textContent).toBe("");
              expect(speech).toEqual(queuedSpeech);
            }
            const top = f.box.scrollTop;
            const focus = document.activeElement;
            const status = navigationStatus(f).textContent;
            const said = [...speech];
            const positioned = geometry.behaviors.length;
            act(() => queued[0]!.run());
            await settle();
            if (change === "live") {
              expect(queued).toHaveLength(2);
              expect(done).not.toHaveBeenCalled();
              expect(document.activeElement).toBe(f.host);
              act(() => queued[1]!.run());
              await settle();
              expect(await result).toEqual({ ok: true, focus: "message" });
              expect(document.activeElement).toBe(f.article("older"));
              expect(geometry.behaviors.length).toBeGreaterThan(positioned);
              expect(navigationStatus(f).textContent).toBe("");
            } else {
              expect(f.box.scrollTop).toBe(top);
              expect(geometry.behaviors).toHaveLength(positioned);
              expect(document.activeElement).toBe(focus);
              expect(navigationStatus(f).textContent).toBe(status);
              expect(speech).toEqual(said);
            }
            expect(done).toHaveBeenCalledTimes(1);
            const finalTop = f.box.scrollTop;
            const finalFocus = document.activeElement;
            const finalStatus = navigationStatus(f).textContent;
            const finalSaid = [...speech];
            const finalPositions = geometry.behaviors.length;
            act(() => queued[0]!.run());
            await settle();
            expect(f.box.scrollTop).toBe(finalTop);
            expect(geometry.behaviors).toHaveLength(finalPositions);
            expect(document.activeElement).toBe(finalFocus);
            expect(navigationStatus(f).textContent).toBe(finalStatus);
            expect(speech).toEqual(finalSaid);
            expect(done).toHaveBeenCalledTimes(1);
          },
        );
    });

for (const skin of skins) {
  it(`shared-loader-race: ${skin}`, async () => {
    const base = config(),
      gate = deferred<void>();
    let reads = 0;
    const all = [message("older"), ...rows()];
    const client = createWaypointClient({
      ...base,
      conversationId: "a",
      transport: {
        ...base.transport,
        readPage: async (id, input) => {
          const old = !!input.cursor;
          if (old) {
            reads++;
            await gate.promise;
          }
          return {
            conversation: {
              protocol: "1.0",
              id,
              title: "Chat",
              messages: old ? all : rows(),
            },
            snapshotId: "snapshot",
            heldClientMessageIds: [],
            olderCursor: old ? null : "older",
            outline: all.map((row) => ({
              ...row,
              text: row.content,
              revision: "1",
            })),
          };
        },
      },
    });
    clients.add(client);
    await client.ready;
    const a = createRef<WaypointChatHandle>(),
      b = createRef<WaypointChatHandle>();
    render(
      <>
        <WaypointChat
          client={client}
          ref={a}
          {...(skin === "antd" ? { primitives: antdPrimitives } : {})}
        />
        <WaypointChat
          client={client}
          ref={b}
          {...(skin === "antd" ? { primitives: antdPrimitives } : {})}
        />
      </>,
    );
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    tick();
    let first!: Promise<MessageNavigationResult>,
      second!: Promise<MessageNavigationResult>;
    act(() => {
      first = a.current!.navigateToMessage(destination("older"));
    });
    const firstDone = vi.fn();
    void first.then(firstDone);
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await settle();
    expect(reads).toBe(1);
    expect(firstDone).not.toHaveBeenCalled();
    act(() => {
      second = b.current!.navigateToMessage(destination("older"));
    });
    await settle();
    expect(reads).toBe(2);
    act(() => gate.resolve());
    await settle();
    expect(await first).toEqual({ ok: false, code: "unavailable" });
    expect(await second).toEqual({ ok: true, focus: "preserved" });
  });
  for (const focus of ["message", "preserve"] as const)
    for (const pending of [false, true])
      it(`removal-handoff-before-host: ${skin}, ${focus}, pending=${pending}`, async () => {
        const h = awaitedHost({ store: false, messages: rows(40) });
        clients.add(h.client);
        await h.client.ready;
        const ref = createRef<WaypointChatHandle>();
        let armed = false;
        let result: Promise<MessageNavigationResult> | undefined;
        const abort = new AbortController();
        const loaded = deferred<boolean>();
        if (pending)
          vi.spyOn(h.client, "loadMessage").mockReturnValue(loaded.promise);
        function AfterCopy() {
          const snapshot = useWaypointSnapshot(h.client);
          useLayoutEffect(() => {
            if (
              armed &&
              !result &&
              snapshot.conversation?.messages.some((row) => row.id === "copy")
            )
              result = ref.current!.navigateToMessage(
                {
                  version: 1,
                  conversationId: "conversation-a",
                  messageId: pending ? "older" : "m2",
                },
                { focus, signal: abort.signal },
              );
          }, [snapshot]);
          return null;
        }
        function Bubble({ children }: { children?: ReactNode }) {
          const box = useRef<HTMLDivElement>(null);
          useLayoutEffect(() => {
            const article = box.current?.closest("article");
            if (article?.dataset.messageId === "copy")
              vi.spyOn(article, "focus").mockImplementation(() => {});
          }, []);
          return <div ref={box}>{children}</div>;
        }
        render(
          <TranscriptWindowThresholdContext value={1}>
            <WaypointChat
              client={h.client}
              ref={ref}
              parts={{ bubble: Bubble }}
              {...(skin === "antd" ? { primitives: antdPrimitives } : {})}
            />
            <AfterCopy />
          </TranscriptWindowThresholdContext>,
        );
        await act(async () => {
          await vi.dynamicImportSettled();
          await h.send("Question");
        });
        tick();
        const sent = document.querySelector<HTMLElement>(
          'article[data-pending-id]:has([data-pending-status="sent"])',
        )!;
        expect(sent).not.toBeNull();
        act(() => sent.focus());
        act(() => geometry.user("wheel", -10000));
        tick();
        act(() => vi.advanceTimersByTime(151));
        const top = geometry.box().scrollTop;
        const id = h.log.sends.find(
          (row) => row.kind === "message",
        )!.clientMessageId!;
        h.push(storedUser("copy", "Question", id, 1000));
        armed = true;
        await act(async () => {
          await h.client.refresh();
        });
        tick();
        expect(result).toBeDefined();
        if (pending) {
          const done = vi.fn();
          void result!.then(done);
          await settle();
          expect(done).not.toHaveBeenCalled();
          expect(geometry.box().scrollTop).toBe(top);
          act(() => abort.abort());
          expect(await result).toEqual({ ok: false, code: "cancelled" });
          act(() => loaded.resolve(false));
          await settle();
        } else {
          expect(await result).toEqual({
            ok: true,
            focus: focus === "message" ? "message" : "preserved",
          });
          expect(geometry.box().scrollTop).toBe(100);
          if (focus === "message")
            expect(
              document.activeElement?.getAttribute("data-message-id"),
            ).toBe("m2");
        }
      });
}

for (const skin of skins)
  for (const producer of [
    "fragment",
    "outline",
    "feed",
    "feed-exit",
    "latest",
  ] as const)
    for (const elsewhere of [false, true])
      it(`inactive-navigation-writers: retained removal after ${producer}, elsewhere=${elsewhere}, ${skin}`, async () => {
        const f = await fixture(skin, true);
        const link = producer === "outline" ? await outline(f) : undefined;
        const article = f.article("m2")!;
        let refused: { mockRestore(): void } | undefined;
        try {
          if (producer === "latest")
            act(() => {
              geometry.user("wheel", -200);
              vi.advanceTimersByTime(151);
            });
          act(() => article.focus());
          expect(document.activeElement).toBe(article);
          if (producer === "feed")
            refused = vi
              .spyOn(f.article("m3")!, "focus")
              .mockImplementation(() => {});
          if (producer === "feed-exit")
            refused = vi
              .spyOn(
                screen.getByRole("button", { name: "Message outline" }),
                "focus",
              )
              .mockImplementation(() => {});
          if (producer === "latest")
            refused = vi.spyOn(f.box, "focus").mockImplementation(() => {});
          act(() => {
            if (producer === "fragment") {
              history.replaceState(null, "", `#${article.id}`);
              window.dispatchEvent(new HashChangeEvent("hashchange"));
            }
            if (producer === "outline") fireEvent.click(link!("m2"));
            if (producer === "feed")
              fireEvent.keyDown(article, { key: "PageDown" });
            if (producer === "feed-exit")
              fireEvent.keyDown(article, { key: "Home", ctrlKey: true });
            if (producer === "latest")
              fireEvent.keyDown(article, { key: "ArrowDown", ctrlKey: true });
          });
          await settle();
          if (refused) expect(refused).toHaveBeenCalled();
          refused?.mockRestore();
          refused = undefined;
          expect(article.isConnected).toBe(true);
          expect(document.activeElement).toBe(article);
          if (elsewhere) act(() => f.host.focus());
          await f.update(rows().filter((row) => row.id !== "m2"));
          expect(document.activeElement).toBe(
            elsewhere ? f.host : f.article("m3"),
          );
        } finally {
          refused?.mockRestore();
          history.replaceState(null, "", location.pathname);
        }
      });

for (const skin of skins)
  for (const windowed of [false, true])
    for (const phase of ["loading", "revealing", "completed"] as const)
      it(`body-replaces-focused-descendant: one handoff, ${phase}, windowed=${windowed}, ${skin}`, async () => {
        let holding = false;
        const queued = holdReveals(
          (id) => holding && phase === "revealing" && id === "m2",
        );
        const initial = rows(windowed ? 24 : 10).map((row) =>
          row.id === "m2"
            ? {
                ...row,
                content: "[Read details](https://example.test/details)",
              }
            : row,
        );
        const f = await fixture(skin, windowed, false, initial);
        const prepared = f.navigate(destination("m2"), { focus: "message" });
        await act(async () => {
          await import("../../src/react/message-navigation");
        });
        await settle();
        expect(await prepared).toEqual({ ok: true, focus: "message" });
        holding = true;
        const article = f.article("m2")!;
        const link = article.querySelector<HTMLAnchorElement>("a")!;
        act(() => link.focus());
        const held = phase === "loading" ? holdLoad(f) : undefined;
        const result = f.navigate(destination(held ? "older" : "m2"), {
          focus: "message",
        });
        const done = vi.fn();
        void result.then(done);
        await act(async () => {
          await import("../../src/react/message-navigation");
        });
        await settle();
        if (phase === "completed") {
          expect(await result).toEqual({ ok: true, focus: "message" });
          expect(document.activeElement).toBe(link);
        } else {
          expect(done).not.toHaveBeenCalled();
          if (held) expect(held.load).toHaveBeenCalledExactlyOnceWith("older");
          else expect(queued).toHaveLength(1);
        }
        const status = navigationStatus(f).textContent;
        const speech = recordNavigationSpeech(f);
        const moves = vi.spyOn(HTMLElement.prototype, "focus");
        try {
          await f.replace("regenerate", "m2", "Replacement plain text");
          expect(link.isConnected).toBe(false);
          if (phase === "completed") {
            expect(moves).toHaveBeenCalledTimes(1);
            expect(moves.mock.instances[0]).toBe(article);
            expect(document.activeElement).toBe(article);
            expect(navigationStatus(f).textContent).toBe(status);
          } else {
            expect(await result).toEqual({ ok: false, code: "interrupted" });
            expect(moves).not.toHaveBeenCalled();
            expect(document.activeElement).toBe(document.body);
            expect(navigationStatus(f).textContent).toBe("");
          }
          const count = moves.mock.calls.length;
          if (held) act(() => held.resolve(true));
          for (const callback of queued) act(() => callback.run());
          await settle();
          expect(moves).toHaveBeenCalledTimes(count);
          expect(done).toHaveBeenCalledTimes(1);
          expect(speech).toEqual([]);
        } finally {
          moves.mockRestore();
        }
      });

for (const skin of skins)
  it(`dispose-signal: pending Stop and navigation with a throwing subscriber, ${skin}`, async () => {
    const order: string[] = [];
    const closed = vi.fn();
    const base = config();
    const h = awaitedHost({
      messages: [
        ...rows(10),
        { ...message("writing", "Partial"), status: "writing" },
      ],
      config: {
        platform: { ...base.platform, subscribeOnline: () => closed },
      },
    });
    clients.add(h.client);
    await h.client.ready;
    const ref = createRef<WaypointChatHandle>();
    render(
      <WaypointChat
        ref={ref}
        client={h.client}
        {...(skin === "antd" ? { primitives: antdPrimitives } : {})}
      />,
    );
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    tick();
    const loaded = deferred<boolean>();
    vi.spyOn(h.client, "loadMessage").mockReturnValue(loaded.promise);
    let navigation!: Promise<MessageNavigationResult>;
    act(() => {
      navigation = ref.current!.navigateToMessage(
        destination("older", "conversation-a"),
      );
    });
    await settle();
    const done = vi.fn();
    void navigation.then(done);
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await settle();
    expect(h.client.loadMessage).toHaveBeenCalledWith("older");
    expect(done).not.toHaveBeenCalled();
    let stopping!: Promise<void>;
    act(() => {
      stopping = h.client.stopReply();
    });
    expect(h.client.isStoppingReply()).toBe(true);
    const callback = vi.fn(() => {
      order.push(`stop:${h.client.isStoppingReply()}`);
      throw new Error("Host subscriber failed");
    });
    h.client.subscribe(callback);
    const signal = h.client.signal!;
    closed.mockImplementation(() => order.push(`cleanup:${signal.aborted}`));
    signal.addEventListener("abort", () => {
      order.push(`abort:${h.client.isStoppingReply()}`);
      h.client.dispose();
    });
    act(() => {
      expect(() => h.client.dispose()).not.toThrow();
    });
    expect(signal.aborted).toBe(true);
    expect(signal.reason.name).toBe("AbortError");
    expect(h.client.isStoppingReply()).toBe(false);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["stop:false", "cleanup:true", "abort:false"]);
    expect(closed).toHaveBeenCalledTimes(1);
    await settle();
    expect(await navigation).toEqual({ ok: false, code: "disposed" });
    expect(done).toHaveBeenCalledTimes(1);
    act(() => loaded.resolve(true));
    await act(async () => {
      await stopping;
    });
    const reason = signal.reason;
    act(() => h.client.dispose());
    expect(signal.reason).toBe(reason);
    expect(order).toEqual(["stop:false", "cleanup:true", "abort:false"]);
    expect(h.log.sends).toEqual([]);
  });

for (const skin of skins)
  it(`reply-during-page-read: ${skin}`, async () => {
    const base = config(),
      gate = deferred<void>();
    const reply = message("reply", "Fresh");
    const all = [message("older"), ...rows()];
    let withReply = false;
    let listener: ((event: TransportEvent) => void) | undefined;
    const client = createWaypointClient({
      ...base,
      conversationId: "a",
      transport: {
        ...base.transport,
        subscribe: (_id, fn) => {
          listener = fn;
          return () => {};
        },
        readPage: async (id, input) => {
          const old = !!input.cursor;
          if (old) await gate.promise;
          const outlineRows = [...all, ...(withReply ? [reply] : [])];
          return {
            conversation: {
              protocol: "1.0",
              id,
              title: "Chat",
              messages: old ? all : withReply ? [...rows(), reply] : rows(),
            },
            snapshotId: "snapshot",
            heldClientMessageIds: [],
            olderCursor: old ? null : "older",
            outline: outlineRows.map((row) => ({
              ...row,
              text: row.content,
              revision: "1",
            })),
          };
        },
      },
    });
    clients.add(client);
    await client.ready;
    const ref = createRef<WaypointChatHandle>();
    render(
      <>
        <input aria-label="Host input" />
        <WaypointChat
          client={client}
          ref={ref}
          {...(skin === "antd" ? { primitives: antdPrimitives } : {})}
        />
      </>,
    );
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    tick();
    const field = screen.getByLabelText("Host input");
    act(() => field.focus());
    let result!: Promise<MessageNavigationResult>;
    act(() => {
      result = ref.current!.navigateToMessage(destination("older"));
    });
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await settle();
    // A reply streams and ends while the older page is still in flight.
    withReply = true;
    let sequence = 0;
    const frame = (value: Record<string, unknown>) =>
      listener!({
        type: "frame",
        frame: { protocol: "1.0", sequence: ++sequence, ...value } as never,
      });
    act(() => {
      frame({ type: "message.start", messageId: "reply", role: "assistant" });
      frame({ type: "text.delta", messageId: "reply", text: "Fresh" });
      frame({ type: "message.end", messageId: "reply", status: "completed" });
    });
    await settle();
    act(() => gate.resolve());
    await settle();
    expect(await result).toEqual({ ok: true, focus: "preserved" });
    const status = geometry
      .box()
      .closest(".waypoint")!
      .querySelector<HTMLElement>("[data-navigation-status]")!;
    expect(status.textContent).toBe(
      "Message shown. Following new messages is paused.",
    );
    client.dispose();
  });

it("an unchanged scroll padding and size add no measuring element while a request waits", async () => {
  const f = await fixture("neutral");
  let holding = true;
  const queued = holdReveals((id) => {
    // Hold only the first reveal; the positioning that follows runs.
    if (id === "m6" && holding) {
      holding = false;
      return true;
    }
    return false;
  });
  // The reader's focus stays in another article the destination can be
  // shown beside, while the request waits for its reveal.
  act(() => f.article("m4")!.focus());
  // jsdom keeps no computed scroll padding and resolves no percentage
  // widths, so both answers come through this spy.
  const view = f.box.ownerDocument.defaultView!;
  const original = view.getComputedStyle;
  let declared = "10%";
  const styles = vi
    .spyOn(view, "getComputedStyle")
    .mockImplementation((element: Element, pseudo?: string | null) => {
      const style = original.call(view, element, pseudo);
      if (element === f.box)
        return new Proxy(style, {
          get(target, property) {
            return property === "scrollPaddingTop"
              ? declared
              : Reflect.get(target, property);
          },
        });
      if (element.parentElement?.hasAttribute("inert"))
        return new Proxy(style, {
          get(target, property) {
            return property === "width"
              ? "30px"
              : Reflect.get(target, property);
          },
        });
      return style;
    });
  let measured = 0;
  const seen = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node instanceof HTMLElement && node.hasAttribute("inert"))
          measured++;
  });
  seen.observe(f.box.ownerDocument.body, { childList: true });
  const result = f.navigate(destination("m6"));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  await settle();
  expect(queued.length).toBe(1);
  expect(measured).toBe(1);
  // Reads that change neither the declared padding nor the size it
  // resolves against write no measuring element; plain position reads
  // are fine, the element is the expensive part.
  for (let read = 0; read < 5; read++)
    await act(async () => {
      await f.client.refresh();
    });
  await settle();
  expect(measured).toBe(1);
  // A changed value resolves again …
  declared = "20%";
  await f.update([...rows(), message("extra1")]);
  await settle();
  expect(measured).toBe(2);
  // … and so does the size it resolves against.
  geometry.clientHeight = 320;
  await f.update([...rows(), message("extra1"), message("extra2")]);
  await settle();
  expect(measured).toBe(3);
  geometry.clientHeight = 300;
  styles.mockRestore();
  seen.disconnect();
  act(() => queued[0]!.run());
  await settle();
  expect(await result).toEqual({ ok: true, focus: "preserved" });
});

it("an outline jump in the same layout records what it records today", async () => {
  const f = await fixture("neutral");
  const link = await outline(f);
  fireEvent.click(link("m6"));
  await settle();
  // The jump lands the target at the top of the box and records it as the
  // first message below that top.
  expect(f.box.scrollTop).toBe(500);
  // A row above grows: the recorded anchor keeps the target in place.
  geometry.heights.set("m1", 220);
  await f.update(rows());
  await settle();
  expect(f.box.scrollTop).toBe(620);
  expect(
    Math.round(
      f.article("m6")!.getBoundingClientRect().top -
        f.box.getBoundingClientRect().top,
    ),
  ).toBe(0);
  // The anchor itself goes: the next message takes its offset.
  const kept = rows().filter((row) => row.id !== "m6");
  await f.update(kept);
  await settle();
  expect(f.box.scrollTop).toBe(620);
  expect(
    Math.round(
      f.article("m7")!.getBoundingClientRect().top -
        f.box.getBoundingClientRect().top,
    ),
  ).toBe(0);
});

it("a removed held target does not hand its hold to the neighbour", async () => {
  const f = await fixture("neutral");
  // A declared scroll padding the placement cannot reach: the landing
  // clamps at the top while the hold keeps the requested offset.
  geometry.heights.set("m1", 10);
  await f.update(rows());
  await settle();
  const view = f.box.ownerDocument.defaultView!;
  const original = view.getComputedStyle;
  const styles = vi
    .spyOn(view, "getComputedStyle")
    .mockImplementation((element: Element, pseudo?: string | null) => {
      const style = original.call(view, element, pseudo);
      if (element !== f.box) return style;
      return new Proxy(style, {
        get(target, property) {
          return property === "scrollPaddingTop"
            ? "64px"
            : Reflect.get(target, property);
        },
      });
    });
  expect(await f.navigate(destination("m2"), { focus: "preserve" })).toEqual({
    ok: true,
    focus: "preserved",
  });
  styles.mockRestore();
  expect(f.box.scrollTop).toBe(0);
  expect(
    Math.round(
      f.article("m2")!.getBoundingClientRect().top -
        f.box.getBoundingClientRect().top,
    ),
  ).toBe(10);
  // The held target goes: the neighbour takes the offset, but nobody
  // requested the offset for it, so the clamp records the actual position
  // instead of holding the neighbour at the requested one.
  const kept = rows().filter((row) => row.id !== "m2");
  await f.update(kept);
  await settle();
  expect(f.box.scrollTop).toBe(0);
  expect(
    Math.round(
      f.article("m3")!.getBoundingClientRect().top -
        f.box.getBoundingClientRect().top,
    ),
  ).toBe(10);
  // Room arrives above the neighbour: the recorded anchor keeps the
  // reader-equivalent position, the way an ordinary anchor does; the hold
  // the removed target requested does not pull the neighbour to it.
  geometry.heights.set("m1", 210);
  await f.update(kept);
  await settle();
  expect(f.box.scrollTop).toBe(0);
  expect(
    Math.round(
      f.article("m3")!.getBoundingClientRect().top -
        f.box.getBoundingClientRect().top,
    ),
  ).toBe(210);
});
