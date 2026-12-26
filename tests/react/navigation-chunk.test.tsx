// @vitest-environment jsdom
import { createRef } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  MessageNavigationOptions,
  WaypointChatHandle,
} from "../../src/react/index";
import type { WaypointClient } from "../../src/index";
import { antdPrimitives } from "../../src/skin-antd/index";
import { config } from "../support/client";
import { installBrowserClock } from "../support/browser-clock";
import {
  installGeometry,
  installResizeObserver,
} from "../support/transcript-geometry";

const clients: WaypointClient[] = [];
const restores: (() => void)[] = [];
let release = () => {};
let WaypointChat: (typeof import("../../src/react/index"))["WaypointChat"];
let createWaypointClient: (typeof import("../../src/index"))["createWaypointClient"];
beforeEach(async () => {
  vi.resetModules();
  ({ WaypointChat } = await import("../../src/react/index"));
  ({ createWaypointClient } = await import("../../src/index"));
});
afterEach(async () => {
  release();
  await vi.dynamicImportSettled();
  cleanup();
  for (const client of clients.splice(0)) client.dispose();
  for (const restore of restores.splice(0).reverse()) restore();
  vi.doUnmock("../../src/react/message-navigation");
  vi.resetModules();
});
async function fixture(
  skin: "neutral" | "antd",
  fails: boolean | "once" = false,
  held = false,
) {
  let calls = 0;
  const gate = held
    ? new Promise<void>((resolve) => {
        release = resolve;
      })
    : Promise.resolve();
  vi.doMock("../../src/react/message-navigation", async (original) => {
    calls++;
    await gate;
    if (fails === true || (fails === "once" && calls === 1))
      throw new Error("Private chunk download detail");
    return original();
  });
  restores.push(installBrowserClock(), installResizeObserver());
  const geometry = installGeometry();
  restores.push(geometry.restore);
  const base = config();
  const client = createWaypointClient({
    ...base,
    conversationId: "a",
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: Array.from({ length: 10 }, (_, i) => ({
          id: `m${i + 1}`,
          role: "assistant" as const,
          content: "Message",
          blocks: [],
          createdAt: 1,
        })),
      }),
    },
  });
  clients.push(client);
  await client.ready;
  const ref = createRef<WaypointChatHandle>();
  const view = render(
    <>
      <button>Host navigation</button>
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
  act(() => vi.advanceTimersByTime(0));
  const host = screen.getByRole("button", { name: "Host navigation" });
  act(() => host.focus());
  const call = (options?: MessageNavigationOptions, messageId = "m2") => {
    let result!: ReturnType<WaypointChatHandle["navigateToMessage"]>;
    act(() => {
      result = ref.current!.navigateToMessage(
        { version: 1, conversationId: "a", messageId },
        { focus: "message", ...options },
      );
    });
    return result;
  };
  return { call, calls: () => calls, host, box: geometry.box(), view, client };
}
for (const skin of ["neutral", "antd"] as const) {
  for (const fails of [false, true])
    for (const event of ["dispose", "abort", "timeout"] as const)
      it(`cold navigation settles ${event} before the chunk ${fails ? "rejects" : "loads"} (${skin})`, async () => {
        const f = await fixture(skin, fails, true);
        const caller = new AbortController();
        const done = vi.fn();
        const top = f.box.scrollTop;
        const result = f.call({ signal: caller.signal, timeoutMs: 1 });
        void result.then(done);
        act(() => {
          if (event === "dispose") f.client.dispose();
          if (event === "abort") caller.abort();
          if (event === "timeout") vi.advanceTimersByTime(1);
        });
        await act(async () => {
          await Promise.resolve();
        });
        const expected = {
          ok: false,
          code:
            event === "abort"
              ? "cancelled"
              : event === "dispose"
                ? "disposed"
                : "timeout",
        };
        expect(done).toHaveBeenCalledExactlyOnceWith(expected);
        const status = f.view.container.querySelector(
          "[data-navigation-status]",
        )?.textContent;
        expect(status).toBe(
          event === "timeout" ? "Message navigation timed out." : "",
        );
        await act(async () => {
          release();
          await vi.dynamicImportSettled();
        });
        expect(await result).toEqual(expected);
        expect(done).toHaveBeenCalledTimes(1);
        expect(f.box.scrollTop).toBe(top);
        expect(document.activeElement).toBe(f.host);
        expect(
          f.view.container.querySelector("[data-navigation-status]")
            ?.textContent,
        ).toBe(status);
      });
  it(`newest-wins before the navigation chunk loads (${skin})`, async () => {
    const f = await fixture(skin, false, true);
    const done = vi.fn();
    const first = f.call();
    void first.then(done);
    const second = f.call(undefined, "m3");
    await act(async () => {
      await Promise.resolve();
    });
    expect(done).toHaveBeenCalledExactlyOnceWith({
      ok: false,
      code: "superseded",
    });
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
    expect(await second).toEqual({ ok: true, focus: "message" });
    expect(await first).toEqual({ ok: false, code: "superseded" });
    expect(done).toHaveBeenCalledTimes(1);
    expect(document.activeElement?.getAttribute("data-message-id")).toBe("m3");
  });
  it(`invalid-keeps-current before the navigation chunk loads (${skin})`, async () => {
    const f = await fixture(skin, false, true);
    const done = vi.fn();
    const rejected = vi.fn();
    const result = f.call();
    void result.then(done);
    void f.call(undefined, "").then(rejected);
    await act(async () => {
      await Promise.resolve();
    });
    expect(rejected).toHaveBeenCalledExactlyOnceWith({
      ok: false,
      code: "invalid-destination",
    });
    expect(done).not.toHaveBeenCalled();
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
    expect(await result).toEqual({ ok: true, focus: "message" });
    expect(done).toHaveBeenCalledTimes(1);
    expect(document.activeElement?.getAttribute("data-message-id")).toBe("m2");
  });
  it.each([
    ["timeout", "dispose", "timeout"],
    ["dispose", "timeout", "disposed"],
    ["latest", "wheel", "superseded"],
    ["wheel", "latest", "interrupted"],
    ["abort", "dispose", "cancelled"],
    ["dispose", "abort", "disposed"],
    ["visit", "timeout", "wrong-conversation"],
    ["unmount", "dispose", "detached"],
  ] as const)(
    `guard-precedence: cold %s then %s (${skin})`,
    async (first, second, code) => {
      const f = await fixture(skin, true, true);
      const caller = new AbortController();
      const done = vi.fn();
      const result = f.call({ signal: caller.signal, timeoutMs: 1 });
      void result.then(done);
      const event = async (kind: typeof first | typeof second) => {
        let visit: Promise<unknown> | undefined;
        act(() => {
          switch (kind) {
            case "timeout":
              vi.advanceTimersByTime(1);
              break;
            case "dispose":
              f.client.dispose();
              break;
            case "abort":
              caller.abort();
              break;
            case "wheel":
              fireEvent.wheel(f.box);
              break;
            case "latest":
              fireEvent.click(
                screen.getByRole("button", { name: /^Back to latest/ }),
              );
              break;
            case "visit":
              visit = f.client.switchConversation("other");
              break;
            case "unmount":
              f.view.unmount();
              break;
          }
        });
        if (visit)
          await act(async () => {
            await visit;
          });
      };
      await event(first);
      await event(second);
      await act(async () => {
        await Promise.resolve();
      });
      expect(done).toHaveBeenCalledExactlyOnceWith({ ok: false, code });
      const top = f.box.scrollTop;
      const focus = document.activeElement;
      const latest = !!f.view.container.querySelector("[data-back-to-latest]");
      const status =
        f.view.container.querySelector("[data-navigation-status]")
          ?.textContent ?? "";
      expect(status).toBe("");
      await act(async () => {
        release();
        await vi.dynamicImportSettled();
      });
      expect(await result).toEqual({ ok: false, code });
      expect(done).toHaveBeenCalledTimes(1);
      expect(f.box.scrollTop).toBe(top);
      expect(document.activeElement).toBe(focus);
      expect(!!f.view.container.querySelector("[data-back-to-latest]")).toBe(
        latest,
      );
      expect(
        f.view.container.querySelector("[data-navigation-status]")
          ?.textContent ?? "",
      ).toBe(status);
    },
  );
  it(`navigation chunk loads only on the first handle call (${skin})`, async () => {
    const f = await fixture(skin);
    expect(f.calls()).toBe(0);
    const result = f.call();
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(await result).toEqual({ ok: true, focus: "message" });
    expect(f.calls()).toBe(1);
    expect(document.activeElement?.getAttribute("data-message-id")).toBe("m2");
  });
  it(`navigation chunk failure resolves unavailable without changing the view (${skin})`, async () => {
    const f = await fixture(skin, true);
    const top = f.box.scrollTop;
    const result = f.call();
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(await result).toEqual({ ok: false, code: "unavailable" });
    expect(f.box.scrollTop).toBe(top);
    expect(document.activeElement).toBe(f.host);
    expect(f.view.container.textContent).not.toContain(
      "Private chunk download detail",
    );
    expect(
      f.view.container.querySelector("[data-navigation-status]")?.textContent,
    ).toBe("Message could not be shown.");
  });
  it(`a later navigation asks for the chunk again after a failed download (${skin})`, async () => {
    const f = await fixture(skin, "once");
    const first = f.call();
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(await first).toEqual({ ok: false, code: "unavailable" });
    expect(f.calls()).toBe(1);
    expect(document.activeElement).toBe(f.host);
    const second = f.call();
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(await second).toEqual({ ok: true, focus: "message" });
    expect(f.calls()).toBe(2);
    expect(document.activeElement?.getAttribute("data-message-id")).toBe("m2");
  });
  it(`calls while a chunk download is pending share it and one failure settles both (${skin})`, async () => {
    const f = await fixture(skin, "once", true);
    const done = vi.fn();
    const first = f.call();
    void first.then(done);
    const second = f.call(undefined, "m3");
    await act(async () => {
      await Promise.resolve();
    });
    expect(done).toHaveBeenCalledExactlyOnceWith({
      ok: false,
      code: "superseded",
    });
    expect(f.calls()).toBe(1);
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
    expect(f.calls()).toBe(1);
    expect(await first).toEqual({ ok: false, code: "superseded" });
    expect(await second).toEqual({ ok: false, code: "unavailable" });
    expect(done).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(f.host);
  });
  it(`a cold navigation keeps its mount owner while the chunk loads (${skin})`, async () => {
    const f = await fixture(skin, false, true);
    const result = f.call();
    f.view.unmount();
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
    expect(await result).toEqual({ ok: false, code: "detached" });
  });
  it(`reader focus changes retire a cold navigation before its chunk arrives (${skin})`, async () => {
    const f = await fixture(skin, false, true);
    const result = f.call();
    const field = f.view.container.querySelector("textarea")!;
    act(() => {
      field.focus();
      f.host.focus();
    });
    const top = f.box.scrollTop;
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
    expect(await result).toEqual({ ok: false, code: "interrupted" });
    expect(document.activeElement).toBe(f.host);
    expect(f.box.scrollTop).toBe(top);
  });
}
