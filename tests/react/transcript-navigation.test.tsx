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
function holdLoad(f: Awaited<ReturnType<typeof fixture>>) {
  const held = deferred<boolean>();
  const load = vi.spyOn(f.client, "loadMessage").mockReturnValue(held.promise);
  return { ...held, load };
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
        screen.queryByRole("button", { name: /^Back to latest/ }),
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
        screen.queryByRole("button", { name: /^Back to latest/ }),
      ).toBeNull();
    });
    it("missing-lifetime", async () => {
      const f = await fixture(skin, false, true);
      expect(await f.navigate()).toEqual({ ok: false, code: "unavailable" });
      expect(
        screen.queryByRole("button", { name: /^Back to latest/ }),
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
        screen.queryByRole("button", { name: /^Back to latest/ }),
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

for (const skin of skins)
  for (const windowed of [false, true])
    for (const focus of ["preserve", "message"] as const)
      describe(`${skin}, windowed=${windowed}, focus=${focus}`, () => {
        it(
          focus === "preserve" ? "loaded-preserve" : "loaded-focus",
          async () => {
            const f = await fixture(skin, windowed, false, rows(40));
            expect(await f.navigate(destination(), { focus })).toEqual({
              ok: true,
              focus: focus === "message" ? "message" : "preserved",
            });
            expect(f.article("m2")).toBeDefined();
            expect(f.box.scrollTop).toBe(100);
            expect(document.activeElement).toBe(
              focus === "message" ? f.article("m2") : f.host,
            );
            expect(
              screen.getByRole("button", { name: /^Back to latest/ }),
            ).toBeDefined();
          },
        );
        it("end-still-paused", async () => {
          const f = await fixture(skin, windowed);
          expect((await f.navigate(destination("m10"), { focus })).ok).toBe(
            true,
          );
          expect(geometry.end()).toBe(0);
          expect(
            screen.getByRole("button", { name: /^Back to latest/ }),
          ).toBeDefined();
        });
        it("load-body", async () => {
          const f = await fixture(skin, windowed);
          const held = holdLoad(f);
          const top = f.box.scrollTop;
          const done = vi.fn();
          const result = f.navigate(destination("older"), { focus }).then(done);
          await settle();
          expect(held.load).toHaveBeenCalledOnce();
          expect(done).not.toHaveBeenCalled();
          expect(f.box.scrollTop).toBe(top);
          expect(document.activeElement).toBe(f.host);
          expect(
            screen.getByRole("button", { name: /^Back to latest/ }),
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
          const f = await fixture(skin, windowed);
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
            const f = await fixture(skin, windowed);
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
          const f = await fixture(skin, windowed);
          const held = holdLoad(f);
          const controller = new AbortController();
          const result = f.navigate(destination("older"), {
            focus,
            signal: controller.signal,
          });
          act(() => controller.abort());
          expect(await result).toEqual({ ok: false, code: "cancelled" });
          expect(held.load).toHaveBeenCalledOnce();
        });
        it("navigation-timeout", async () => {
          const f = await fixture(skin, windowed);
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
          const f = await fixture(skin, windowed);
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
          const f = await fixture(skin, windowed);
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
          const f = await fixture(skin, windowed);
          const held = holdLoad(f);
          const result = f.navigate(destination("older"), { focus });
          fireEvent.wheel(f.box);
          expect(await result).toEqual({ ok: false, code: "interrupted" });
          act(() => held.resolve(false));
          await settle();
          expect(document.activeElement).toBe(f.host);
        });
        it("latest-wins", async () => {
          const f = await fixture(skin, windowed);
          const held = holdLoad(f);
          const result = f.navigate(destination("older"), { focus });
          fireEvent.click(
            screen.getByRole("button", { name: /^Back to latest/ }),
          );
          expect(await result).toEqual({ ok: false, code: "superseded" });
          act(() => held.resolve(false));
          await settle();
          expect(geometry.end()).toBe(0);
          expect(
            screen.queryByRole("button", { name: /^Back to latest/ }),
          ).toBeNull();
        });
        it("load-lifecycle-race", async () => {
          const f = await fixture(skin, windowed);
          const held = holdLoad(f);
          const result = f.navigate(destination("older"), { focus });
          act(() => f.client.dispose());
          expect(await result).toEqual({ ok: false, code: "disposed" });
          act(() => held.resolve(true));
          await settle();
          expect(document.activeElement).toBe(f.host);
        });
        it("empty-while-loading", async () => {
          const f = await fixture(skin, windowed);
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
            screen.getByRole("button", { name: /^Back to latest/ }),
          ).toBeDefined();
        });
        it("empty-snapshot-paused", async () => {
          const f = await fixture(skin, windowed);
          expect((await f.navigate(destination(), { focus })).ok).toBe(true);
          await f.update([]);
          expect(f.box.scrollTop).toBe(0);
          expect(
            screen.getByRole("button", { name: /^Back to latest/ }),
          ).toBeDefined();
        });
        it("append-preserves-target", async () => {
          const f = await fixture(skin, windowed);
          await f.navigate(destination(), { focus });
          const top = f.box.scrollTop;
          await f.update(rows(12));
          expect(f.box.scrollTop).toBe(top);
          expect(
            screen.getByRole("button", { name: /^Back to latest/ }),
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
        const result = f.navigate(destination("older"));
        if (producer === "outline") fireEvent.click(link!("m39"));
        if (producer === "feed")
          fireEvent.keyDown(f.article("m40")!, { key: "PageUp" });
        if (producer === "fragment") {
          const anchor = f.article("m39")!.id;
          act(() => {
            history.replaceState(null, "", `#${anchor}`);
            window.dispatchEvent(new HashChangeEvent("hashchange"));
          });
        }
        expect(await result).toEqual({ ok: false, code: "superseded" });
        act(() => held.resolve(false));
        await settle();
        history.replaceState(null, "", location.pathname);
      });
      it("internal-reveal-before-host", async () => {
        const f = await fixture(skin, true, false, rows(40));
        const link = producer === "outline" ? await outline(f) : undefined;
        const first = f.box.querySelector<HTMLElement>(
          "article[data-message-id]",
        )!;
        const previous = `m${Number(first.dataset.messageId!.slice(1)) - 1}`;
        if (producer === "feed") act(() => first.focus());
        const prefix = f.article("m40")!.id.slice(0, -3);
        let result!: Promise<MessageNavigationResult>;
        act(() => {
          if (producer === "outline") fireEvent.click(link!("m2"));
          if (producer === "feed") fireEvent.keyDown(first, { key: "PageUp" });
          if (producer === "fragment") {
            history.replaceState(null, "", `#${prefix}m2`);
            window.dispatchEvent(new HashChangeEvent("hashchange"));
          }
          result = f.ref.current!.navigateToMessage(destination("m40"), {
            focus: "message",
          });
        });
        expect(await result).toEqual({ ok: true, focus: "message" });
        expect(document.activeElement).toBe(f.article("m40"));
        expect(geometry.end()).toBe(0);
        expect(f.article(previous)?.contains(document.activeElement)).not.toBe(
          true,
        );
        history.replaceState(null, "", location.pathname);
      });
      it("queued-effect-generation", async () => {
        const f = await fixture(skin, true, false, rows(40));
        const link = producer === "outline" ? await outline(f) : undefined;
        const first = f.box.querySelector<HTMLElement>(
          "article[data-message-id]",
        )!;
        if (producer === "feed") act(() => first.focus());
        const prefix = f.article("m40")!.id.slice(0, -3);
        act(() => {
          if (producer === "outline") fireEvent.click(link!("m2"));
          if (producer === "feed") fireEvent.keyDown(first, { key: "PageUp" });
          if (producer === "fragment") {
            history.replaceState(null, "", `#${prefix}m2`);
            window.dispatchEvent(new HashChangeEvent("hashchange"));
          }
          fireEvent.wheel(f.box);
        });
        await settle();
        expect(geometry.end()).toBe(0);
        expect(document.activeElement).toBe(
          producer === "feed" ? first : f.host,
        );
        history.replaceState(null, "", location.pathname);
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
        it("body-replaces-focused-descendant", async () => {
          const f = await fixture(skin, windowed, false, initial());
          await f.navigate(destination(), { focus: "message" });
          fireEvent.click(
            screen.getByRole("button", { name: /^Back to latest/ }),
          );
          const link = f.article("m2")!.querySelector<HTMLAnchorElement>("a")!;
          act(() => link.focus());
          await f.replace(producer, "m2", "Replacement body");
          expect(link.isConnected).toBe(false);
          expect(document.activeElement).toBe(f.article("m2"));
          expect(
            screen.queryByRole("button", { name: /^Back to latest/ }),
          ).toBeNull();
          expect(geometry.end()).toBe(0);
        });
        for (const focused of ["article", "descendant"])
          it(`body-replacement-retains-completed-focus: ${focused}`, async () => {
            const f = await fixture(skin, windowed, false, initial());
            await f.navigate(destination(), { focus: "message" });
            fireEvent.click(
              screen.getByRole("button", { name: /^Back to latest/ }),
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
              screen.queryByRole("button", { name: /^Back to latest/ }),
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
          const result = f.navigate(destination("older"));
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
