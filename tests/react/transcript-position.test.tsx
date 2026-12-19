// @vitest-environment jsdom
// Where the transcript rests (Table T) and where focus goes when a focused
// message, outline link or Back to latest is removed (F6), in a controlled
// box geometry. The real-browser half is tests/browser/transcript.spec.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { WaypointChat, type WaypointChatProps } from "../../src/react/index";
import { createPortal } from "react-dom";
import { antdPrimitives } from "../../src/skin-antd/index";
import { createFormatter, english } from "../../src/react/i18n";
import { createWaypointClient as makeClient } from "../../src/core/client";
import { installBrowserClock } from "../support/browser-clock";
import { GESTURE_IDLE_MS } from "../../src/react/transcript";
import { messagePosition } from "../../src/react/navigation-position";
import type { Conversation, Message } from "../../src/protocol/generated";
import { config } from "../support/client";
import { keptOrigins } from "../../src/react/focus";
import { useState } from "react";
import {
  installGeometry,
  installResizeObserver,
  notifyResize,
  type Geometry,
} from "../support/transcript-geometry";

const clients = new Set<ReturnType<typeof makeClient>>();
const createWaypointClient = (options: Parameters<typeof makeClient>[0]) => {
  const client = makeClient(options);
  clients.add(client);
  return client;
};
let restoreClock: () => void;

const skins: [string, object][] = [
  ["neutral", {}],
  ["antd", { primitives: antdPrimitives }],
];
let geometry: Geometry;
let restoreObserver: () => void;
beforeEach(() => {
  restoreClock = installBrowserClock();
  restoreObserver = installResizeObserver();
  geometry = installGeometry();
});
afterEach(() => {
  try {
    cleanup();
    for (const client of clients) client.dispose();
  } finally {
    try {
      clients.clear();
      geometry.restore();
      restoreObserver();
    } finally {
      restoreClock();
    }
  }
});

const message = (id: string, content = id): Message =>
  ({
    id,
    role: "assistant",
    content,
    blocks: [],
    createdAt: 1,
    status: "completed",
  }) as Message;
const many = (count: number, prefix = "m") =>
  Array.from({ length: count }, (_, index) => message(`${prefix}${index + 1}`));
const deliverScrollTask = () =>
  act(() => {
    vi.advanceTimersByTime(0);
  });
const readWindowFrame = () =>
  act(() => {
    vi.advanceTimersToNextFrame();
  });
const deliverLayout = () => {
  deliverScrollTask();
  readWindowFrame();
  deliverScrollTask();
};
const advanceGesture = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
async function chat(
  messages: Message[],
  skin: object = {},
  waitForFormatting: boolean = true,
) {
  const base = config();
  const shown: Record<string, Message[]> = { a: messages, b: many(2, "b") };
  const client = createWaypointClient({
    ...base,
    conversationId: "a",
    transport: {
      ...base.transport,
      read: async (id) =>
        ({
          protocol: "1.0",
          id,
          title: id,
          messages: shown[id] ?? [],
        }) as Conversation,
    },
  });
  await client.ready;
  render(<WaypointChat client={client} {...skin} />);
  if (waitForFormatting)
    await act(async () => {
      await vi.dynamicImportSettled();
    });
  expect(client.getSnapshot().conversation?.id).toBe("a");
  deliverLayout();
  return {
    client,
    set: async (next: Message[], id = "a") => {
      shown[id] = next;
      await act(async () => {
        await client.refresh();
      });
      geometry.layout();
      deliverLayout();
    },
    switchTo: async (id: string) => {
      await act(async () => {
        await client.switchConversation(id);
      });
      geometry.layout();
      deliverLayout();
    },
  };
}
const latest = () =>
  screen.queryByRole("button", { name: english["chat.latest"] });
const box = () => geometry.box();
const article = (id: string) =>
  box().querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
/** A user scroll, then its scroll event. */
const user = async (kind: Parameters<Geometry["user"]>[0], delta: number) => {
  act(() => geometry.user(kind, delta));
  deliverLayout();
};
/** Unpinned, far from the end: 10 rows of 100 in a 300 box, at the top. */
async function unpinnedAtTop(skin: object) {
  const view = await chat(many(10), skin);
  await user("wheel", -1000);
  advanceGesture(200);
  deliverLayout();
  expect(geometry.top()).toBe(0);
  expect(latest()).not.toBeNull();
  return view;
}

describe.each(skins)("transcript position (%s)", (_, skin) => {
  it.each(["append", "refresh", "row resize", "box resize"] as const)(
    "inactive-navigation-writers: a script reading position survives %s",
    async (change) => {
      const view = await unpinnedAtTop(skin);
      act(() => geometry.scrollTo(300));
      deliverLayout();
      const offset = article("m4").getBoundingClientRect().top;
      if (change === "append" || change === "refresh")
        await view.set(many(change === "append" ? 11 : 10));
      else {
        if (change === "row resize") geometry.heights.set("m1", 140);
        else geometry.clientHeight = 250;
        act(() => geometry.layout());
        deliverLayout();
      }
      expect(article("m4").getBoundingClientRect().top).toBe(offset);
      expect(
        screen.queryByRole("button", { name: /^Back to latest/ }),
      ).not.toBeNull();
    },
  );
  it("inactive-navigation-writers: a script position wins before its scroll event", async () => {
    const view = await unpinnedAtTop(skin);
    act(() => geometry.scrollTo(300));
    await view.set(many(11));
    expect(geometry.top()).toBe(300);
    expect(
      screen.queryByRole("button", { name: /^Back to latest/ }),
    ).not.toBeNull();
  });
  it("at the end and pinned on the first render, after a switch, and from empty to non-empty", async () => {
    const { set, switchTo } = await chat(many(10), skin);
    expect(geometry.end()).toBe(0);
    expect(latest()).toBeNull();
    await user("wheel", -300);
    expect(latest()).not.toBeNull();
    await switchTo("b");
    await set(many(8, "b"), "b");
    expect(geometry.end()).toBe(0);
    expect(latest()).toBeNull();
    await set([], "b");
    await set(many(6, "c"), "b");
    expect(geometry.end()).toBe(0);
    expect(latest()).toBeNull();
  });
  it("pinned: every size change returns to the end, a browser clamp included", async () => {
    const { set } = await chat(many(5), skin);
    expect(geometry.end()).toBe(0);
    // A message arrives.
    await set(many(6));
    expect(geometry.end()).toBe(0);
    // The newest grows.
    geometry.heights.set("m6", 400);
    geometry.layout();
    deliverLayout();
    expect(geometry.end()).toBe(0);
    // A delayed image in an earlier message.
    geometry.heights.set("m1", 250);
    geometry.layout();
    deliverLayout();
    expect(geometry.end()).toBe(0);
    // The box is resized.
    geometry.clientHeight = 200;
    geometry.layout();
    deliverLayout();
    expect(geometry.end()).toBe(0);
    // Shortened and replaced; then a shrink the browser clamps, and a grow.
    await set([message("m1"), message("x1")]);
    expect(geometry.end()).toBe(0);
    geometry.heights.set("m1", 100);
    geometry.layout();
    deliverLayout();
    geometry.heights.set("x1", 600);
    geometry.layout();
    deliverLayout();
    expect(geometry.end()).toBe(0);
    expect(latest()).toBeNull();
  });
  it("a browser clamp whose scroll event comes frames after the shrink, with a wheel token live, stays pinned", async () => {
    await chat(many(10), skin);
    // A downward wheel at the end scrolls nothing.
    await user("wheel", 50);
    // The newest shrinks; the clamp's scroll event arrives before any size
    // observer has reported it.
    geometry.heights.set("m10", 10);
    expect(geometry.end()).toBe(0);
    deliverLayout();
    expect(latest()).toBeNull();
    geometry.heights.set("m10", 500);
    geometry.layout();
    deliverLayout();
    expect(geometry.end()).toBe(0);
    expect(latest()).toBeNull();
  });
  it("a scroll with no user input (a host script) changes no pin", async () => {
    await chat(many(10), skin);
    geometry.scrollTo(300);
    deliverLayout();
    expect(latest()).toBeNull();
    geometry.heights.set("m10", 150);
    geometry.layout();
    deliverLayout();
    expect(geometry.end()).toBe(0);
  });
  it("a scrollbar drag that pauses before it moves is still the user's scroll", async () => {
    await chat(many(10), skin);
    expect(latest()).toBeNull();
    // The pointer goes down on the scrollbar and rests there.
    box().dispatchEvent(new Event("pointerdown"));
    advanceGesture(200);
    deliverLayout();
    // Content changes while the pointer is held.
    geometry.heights.set("m10", 150);
    geometry.layout();
    advanceGesture(200);
    deliverLayout();
    expect(geometry.end()).toBe(0);
    // Then the drag moves up, and the pointer is released.
    geometry.scrollTo(geometry.top() - 100);
    deliverLayout();
    document.dispatchEvent(new Event("pointerup"));
    deliverLayout();
    expect(latest()).not.toBeNull();
  });
  it.each(["wheel", "key", "drag"] as const)(
    "an upward %s scroll inside 24 px unpins",
    async (kind) => {
      await chat(many(10), skin);
      expect(latest()).toBeNull();
      const schedule = vi.spyOn(globalThis, "setTimeout");
      try {
        act(() => geometry.user(kind, -10));
        expect(vi.isFakeTimers()).toBe(true);
        expect(schedule).toHaveBeenCalledWith(
          expect.any(Function),
          GESTURE_IDLE_MS,
        );
      } finally {
        schedule.mockRestore();
      }
      expect(latest()).toBeNull();
      deliverScrollTask();
      readWindowFrame();
      expect(latest()).not.toBeNull();
    },
  );
  it.each([
    [149, true],
    [150, false],
  ])(
    "a scroll after the wheel gesture rests for %s ms pins: %s",
    async (elapsed, pins) => {
      await unpinnedAtTop(skin);
      act(() => geometry.user("wheel", 10));
      deliverScrollTask();
      expect(latest()).not.toBeNull();
      advanceGesture(elapsed);
      geometry.scrollTo(700);
      expect(latest()).not.toBeNull();
      deliverScrollTask();
      expect(latest() === null).toBe(pins);
      readWindowFrame();
      expect(latest() === null).toBe(pins);
    },
  );
  it.each([
    [23, true],
    [24, true],
    [25, false],
  ])(
    "a downward user scroll ending %s px from the end pins: %s",
    async (distance, pins) => {
      await unpinnedAtTop(skin);
      await user("wheel", 700 - distance);
      expect(geometry.end()).toBe(distance);
      expect(latest() === null).toBe(pins);
    },
  );
  it("momentum reaching the end more than 150 ms after the last touchmove pins", async () => {
    await unpinnedAtTop(skin);
    act(() => geometry.user("touch", 300));
    advanceGesture(100);
    geometry.scrollTo(500);
    advanceGesture(100);
    geometry.scrollTo(700);
    deliverScrollTask();
    expect(geometry.end()).toBe(0);
    expect(latest()).toBeNull();
  });
  it("a delta reconciled between touchend and the final momentum scroll still pins", async () => {
    await unpinnedAtTop(skin);
    act(() => geometry.user("touch", 300));
    advanceGesture(50);
    geometry.scrollTo(500);
    advanceGesture(50);
    // The newest grows between frames of the momentum.
    geometry.heights.set("m10", 200);
    geometry.layout();
    advanceGesture(50);
    geometry.scrollTo(800);
    deliverScrollTask();
    expect(geometry.end()).toBe(0);
    expect(latest()).toBeNull();
  });
  it("unpinned: the anchor keeps its offset when content above it grows", async () => {
    await unpinnedAtTop(skin);
    await user("wheel", 250);
    advanceGesture(200);
    deliverLayout();
    // m3 is the first message whose bottom is below the box top, 50 px up.
    const offset = () =>
      article("m3").getBoundingClientRect().top -
      box().getBoundingClientRect().top;
    expect(offset()).toBe(-50);
    geometry.heights.set("m1", 400);
    geometry.layout();
    deliverLayout();
    expect(offset()).toBe(-50);
    expect(latest()).not.toBeNull();
  });
  const offsetOf = (id: string) =>
    article(id).getBoundingClientRect().top - box().getBoundingClientRect().top;
  it("a removed anchor hands on to the next remaining message", async () => {
    const { set } = await unpinnedAtTop(skin);
    await user("wheel", 300);
    advanceGesture(200);
    deliverLayout();
    expect(offsetOf("m4")).toBe(0);
    // Removing m1 too shifts everything up unless the anchor is kept.
    await set(many(10).filter((each) => !["m1", "m4"].includes(each.id)));
    expect(offsetOf("m5")).toBe(0);
    expect(latest()).not.toBeNull();
  });
  it("a removed anchor with nothing after it hands on to the previous message", async () => {
    geometry.heights.set("m7", 1000);
    const { set } = await chat(many(20), skin);
    await user("wheel", -10000);
    advanceGesture(200);
    deliverLayout();
    await user("wheel", 1600);
    advanceGesture(200);
    deliverLayout();
    expect(offsetOf("m8")).toBe(0);
    await set(many(7));
    expect(offsetOf("m7")).toBe(0);
    expect(latest()).not.toBeNull();
  });
  it("the chat's own anchoring scroll during a live gesture is not a user scroll", async () => {
    await unpinnedAtTop(skin);
    await user("wheel", 670);
    expect(geometry.end()).toBe(30);
    // Within the wheel gesture: content grows above the anchor while the
    // box grows, so keeping the anchor scrolls down to 10 px from the end.
    geometry.heights.set("m1", 200);
    geometry.clientHeight = 320;
    geometry.layout();
    deliverLayout();
    expect(geometry.end()).toBe(10);
    expect(latest()).not.toBeNull();
  });
  it("a geometry change that leaves the end within 24 px stays unpinned", async () => {
    await unpinnedAtTop(skin);
    await user("wheel", 670);
    advanceGesture(200);
    deliverLayout();
    expect(geometry.end()).toBe(30);
    geometry.clientHeight = 320;
    geometry.layout();
    deliverLayout();
    expect(geometry.end()).toBeLessThanOrEqual(24);
    expect(latest()).not.toBeNull();
  });
  it("a conversation that becomes empty is pinned, with no Back to latest", async () => {
    const { set } = await unpinnedAtTop(skin);
    await set([]);
    expect(latest()).toBeNull();
    await set(many(10));
    expect(geometry.end()).toBe(0);
    expect(latest()).toBeNull();
  });
  it("Back to latest is shown exactly while unpinned", async () => {
    await chat(many(10), skin);
    expect(latest()).toBeNull();
    await user("wheel", -100);
    expect(latest()).not.toBeNull();
    await user("wheel", 100);
    expect(latest()).toBeNull();
  });
  it.each(["pointer", "Enter", "Space"])(
    "Back to latest by %s: at the end, pinned, focus on the transcript box",
    async (how) => {
      await unpinnedAtTop(skin);
      const button = latest()!;
      button.focus();
      // Focus reaches the box while the button is still there.
      let buttonThen: boolean | undefined;
      box().addEventListener("focus", () => (buttonThen = button.isConnected), {
        once: true,
      });
      if (how === "pointer") fireEvent.click(button);
      else {
        // A native button turns Enter and Space into a click.
        fireEvent.keyDown(button, { key: how === "Enter" ? "Enter" : " " });
        fireEvent.click(button);
      }
      deliverLayout();
      expect(geometry.end()).toBe(0);
      expect(latest()).toBeNull();
      expect(document.activeElement).toBe(box());
      expect(buttonThen).toBe(true);
      expect(box().getAttribute("aria-label")).toBe(english["chat.transcript"]);
      expect(geometry.end()).toBe(0);
    },
  );
  const openOutline = async () => {
    const toggle = screen.getByRole("button", {
      name: english["chat.outline"],
    });
    if (toggle.getAttribute("aria-expanded") !== "true")
      fireEvent.click(toggle);
    await act(async () => {
      await vi.dynamicImportSettled();
    });
  };
  const link = (id: string) =>
    document.querySelector<HTMLAnchorElement>(`[data-outline-link="${id}"]`)!;
  it.each([
    ["downward", 23, true],
    ["downward", 24, true],
    ["downward", 25, false],
    ["upward", 23, true],
    ["upward", 24, true],
    ["upward", 25, false],
  ] as const)(
    "an outline link moving %s and ending %s px from the end pins: %s",
    async (direction, distance, pins) => {
      const rows = many(5);
      // m4's top at the box top leaves m4 and m5 below it: 300 + distance.
      geometry.heights.set("m5", 200 + distance);
      const { set } = await chat(rows, skin);
      await set(rows);
      if (direction === "downward") {
        await user("wheel", -10000);
        advanceGesture(200);
        deliverLayout();
      }
      await openOutline();
      // A pointer press on a link focuses it in Chromium and Firefox.
      link("m4").focus();
      fireEvent.click(link("m4"));
      deliverLayout();
      expect(
        article("m4").getBoundingClientRect().top -
          box().getBoundingClientRect().top,
      ).toBe(0);
      expect(geometry.end()).toBe(distance);
      expect(latest() === null).toBe(pins);
      expect(document.activeElement).toBe(article("m4"));
    },
  );
  it("a long newest message shown from its top stays unpinned and does not jump on the next delta", async () => {
    geometry.heights.set("m3", 900);
    await chat(many(3), skin);
    await openOutline();
    fireEvent.click(link("m3"));
    deliverLayout();
    expect(latest()).not.toBeNull();
    geometry.heights.set("m3", 1200);
    geometry.layout();
    deliverLayout();
    expect(
      article("m3").getBoundingClientRect().top -
        box().getBoundingClientRect().top,
    ).toBe(0);
    expect(latest()).not.toBeNull();
  });
  it("a target removed before activation does nothing", async () => {
    await chat(many(10), skin);
    await openOutline();
    const target = article("m2");
    const parent = target.parentNode!;
    const next = target.nextSibling;
    target.remove();
    deliverLayout();
    link("m2").focus();
    const before = geometry.top();
    try {
      fireEvent.click(link("m2"));
      deliverLayout();
      expect(geometry.top()).toBe(before);
      expect(latest()).toBeNull();
      expect(document.activeElement).toBe(link("m2"));
    } finally {
      parent.insertBefore(target, next);
    }
  });
  it("one-shot moves keep no origins behind them", async () => {
    await chat(many(10), skin);
    await openOutline();
    for (let i = 0; i < 20; i++) {
      const id = `m${(i % 9) + 1}`;
      link(id).focus();
      fireEvent.click(link(id));
      deliverLayout();
    }
    const button = latest();
    if (button) {
      button.focus();
      fireEvent.click(button);
      deliverLayout();
    }
    expect(keptOrigins(document)).toBe(0);
  });
  it("every scroll the chat starts is instant", async () => {
    const { set } = await chat(many(10), skin);
    await user("wheel", -500);
    await set(many(11));
    await openOutline();
    fireEvent.click(link("m2"));
    deliverLayout();
    fireEvent.click(latest() ?? link("m9"));
    deliverLayout();
    expect(geometry.behaviors.length).toBeGreaterThan(0);
    expect(new Set(geometry.behaviors)).toEqual(new Set(["instant"]));
  });
});

describe.each(skins)(
  "the new-reply count on Back to latest (%s)",
  (_, skin) => {
    const latestButton = () =>
      document.querySelector<HTMLElement>("[data-back-to-latest] button");
    const latestName = () => latestButton()?.textContent;
    it("counts distinct new replies while unpinned; deltas, status and the user's messages add nothing; repin resets", async () => {
      const { set } = await chat(many(10), skin);
      await user("wheel", -300);
      expect(latestName()).toBe(english["chat.latest"]);
      await set([...many(10), message("n1", "partial")]);
      expect(latestName()).toBe("Back to latest, 1 new reply");
      await set([
        ...many(10),
        { ...message("n1", "partial and more"), status: "writing" } as Message,
      ]);
      await set([...many(10), message("n1", "done")]);
      expect(latestName()).toBe("Back to latest, 1 new reply");
      await set([
        ...many(10),
        message("n1", "done"),
        { ...message("u1", "mine"), role: "user" } as Message,
        message("n2"),
      ]);
      expect(latestName()).toBe("Back to latest, 2 new replies");
      // Said once, by the arrival announcements: the button is no live region.
      expect(
        latestButton()!.closest('[aria-live], [role="status"], [role="alert"]'),
      ).toBeNull();
      fireEvent.click(latestButton()!);
      deliverLayout();
      expect(latestButton()).toBeNull();
      await user("wheel", -300);
      expect(latestName()).toBe(english["chat.latest"]);
    });
    it("a conversation switch resets the count", async () => {
      const { set, switchTo } = await chat(many(10), skin);
      await user("wheel", -300);
      await set([...many(10), message("n1")]);
      expect(latestName()).toBe("Back to latest, 1 new reply");
      await switchTo("b");
      await set(many(10, "b"), "b");
      await user("wheel", -300);
      expect(latestName()).toBe(english["chat.latest"]);
    });
    it("prepending an older page adds nothing to the count while unpinned", async () => {
      const { set } = await chat(many(10), skin);
      await user("wheel", -300);
      expect(latestName()).toBe(english["chat.latest"]);
      await set([...many(5, "old"), ...many(10)]);
      expect(latestName()).toBe(english["chat.latest"]);
    });
    it("prepending an older page plus one new reply at the end counts only the reply", async () => {
      const { set } = await chat(many(10), skin);
      await user("wheel", -300);
      await set([...many(5, "old"), ...many(10), message("n1")]);
      expect(latestName()).toBe("Back to latest, 1 new reply");
    });
    it("still counts a reply after the tail row is replaced by a confirmed message with the same clientMessageId", async () => {
      const clientSendId = "client-send-1";
      const pendingUser = {
        ...message(clientSendId, "mine"),
        role: "user",
      } as Message;
      const { set } = await chat([...many(10), pendingUser], skin);
      await user("wheel", -300);
      await set([
        ...many(10),
        {
          ...message("server-user-1", "mine"),
          role: "user",
          clientMessageId: clientSendId,
        } as Message,
        message("n1"),
      ]);
      expect(latestName()).toBe("Back to latest, 1 new reply");
    });
    it("counts a new reply after the prior tail message is removed", async () => {
      const { set } = await chat(many(10), skin);
      await user("wheel", -300);
      await set([...many(9), message("n1")]);
      expect(latestName()).toBe("Back to latest, 1 new reply");
    });
  },
);

describe.each(skins)("focus after a removal (%s)", (_, skin) => {
  it("a removed focused message hands focus to the next, else the previous, else the box", async () => {
    const { set } = await chat(many(3), skin);
    article("m2").focus();
    await set([message("m1"), message("m3")]);
    expect(document.activeElement).toBe(article("m3"));
    await set([message("m1")]);
    expect(document.activeElement).toBe(article("m1"));
    await set([]);
    expect(document.activeElement).toBe(box());
  });
  it("a focused message gone because another client is shown hands focus to nothing of that client", async () => {
    const ready = async (messages: Message[]) => {
      const base = config();
      const client = createWaypointClient({
        ...base,
        conversationId: "a",
        transport: {
          ...base.transport,
          read: async (id) =>
            ({ protocol: "1.0", id, title: id, messages }) as Conversation,
        },
      });
      await client.ready;
      return client;
    };
    const first = await ready(many(3));
    const next = await ready([message("m1"), message("m3")]);
    const view = render(<WaypointChat client={first} {...skin} />);
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(article("m2")).not.toBeNull();
    article("m2").focus();
    view.rerender(<WaypointChat client={next} {...skin} />);
    deliverLayout();
    expect(document.activeElement).not.toBe(article("m3"));
    expect(document.activeElement).not.toBe(article("m1"));
  });
  it("focus in a shadow tree inside a removed message hands focus to the next", async () => {
    const { set } = await chat(many(3), skin);
    const host = document.createElement("span");
    article("m2").querySelector('[data-part="bubble"]')!.append(host);
    const input = document.createElement("input");
    host.attachShadow({ mode: "open" }).append(input);
    input.focus();
    await set([message("m1"), message("m3")]);
    expect(document.activeElement).toBe(article("m3"));
  });
  it("the removal handoff looks up the remaining messages once, however long the history", async () => {
    // Forty messages are enough: a lookup per remembered id would make
    // twenty here, far over the bound.
    const { set } = await chat(many(40), skin);
    article("m20").focus();
    const real = Element.prototype.querySelectorAll;
    let lookups = 0;
    const spy = vi
      .spyOn(Element.prototype, "querySelectorAll")
      .mockImplementation(function (this: Element, selector: string) {
        if (selector === "[data-message-id]") lookups++;
        return real.call(this, selector);
      });
    try {
      await set(many(40).filter((each) => each.id !== "m20"));
    } finally {
      spy.mockRestore();
    }
    expect(document.activeElement).toBe(article("m21"));
    expect(lookups).toBeLessThan(5);
  });
  it("a removed focused outline link hands focus to the next link, else the previous", async () => {
    const { set } = await chat(many(3), skin);
    fireEvent.click(
      screen.getByRole("button", { name: english["chat.outline"] }),
    );
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const link = (id: string) =>
      document.querySelector<HTMLElement>(`[data-outline-link="${id}"]`);
    link("m2")!.focus();
    await set([message("m1"), message("m3")]);
    expect(document.activeElement).toBe(link("m3"));
    await set([message("m1")]);
    expect(document.activeElement).toBe(link("m1"));
  });
  it("Back to latest hidden while focused hands focus to the box", async () => {
    await chat(many(10), skin);
    await user("wheel", -200);
    latest()!.focus();
    await user("wheel", 200);
    expect(latest()).toBeNull();
    expect(document.activeElement).toBe(box());
  });
  it.each(["a message", "an outline link", "the composer"])(
    "a host switch with focus on %s moves nothing into the other conversation",
    async (where) => {
      const { switchTo } = await chat(many(3), skin);
      fireEvent.click(
        screen.getByRole("button", { name: english["chat.outline"] }),
      );
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      const composer = screen.getByRole("textbox");
      const target =
        where === "a message"
          ? article("m2")
          : where === "an outline link"
            ? document.querySelector<HTMLElement>('[data-outline-link="m2"]')!
            : composer;
      target.focus();
      await switchTo("b");
      expect(
        document.activeElement === document.body ||
          document.activeElement === composer,
      ).toBe(true);
      if (where === "the composer")
        expect(document.activeElement).toBe(composer);
    },
  );
});

describe("the count's plural forms", () => {
  it("in English and Simplified Chinese", () => {
    const en = createFormatter("en");
    const zh = createFormatter("zh-CN");
    expect(en("chat.latestNew", { count: 1 })).toBe(
      "Back to latest, 1 new reply",
    );
    expect(en("chat.latestNew", { count: 3 })).toBe(
      "Back to latest, 3 new replies",
    );
    expect(zh("chat.latestNew", { count: 3 })).toBe("回到最新消息，3 条新回复");
  });
});

describe.each(skins)("the Back to latest shortcut (%s)", (_, skin) => {
  const latestButton = () =>
    document.querySelector<HTMLElement>("[data-back-to-latest] button");
  const hint = () =>
    document.querySelector<HTMLElement>(
      "[data-back-to-latest] [data-shortcut-hint]",
    );
  const down = (target: Element, modifiers: object = { ctrlKey: true }) =>
    fireEvent.keyDown(target, { key: "ArrowDown", ...modifiers });
  it("Mod+ArrowDown in the chat goes to the latest message, pinned, focus on the box, as Back to latest does", async () => {
    await unpinnedAtTop(skin);
    article("m1").focus();
    // Handled: the page's own use of the key does not run as well.
    expect(down(article("m1"))).toBe(false);
    deliverLayout();
    expect(geometry.end()).toBe(0);
    expect(latest()).toBeNull();
    expect(document.activeElement).toBe(box());
    // Pinned, the key does nothing.
    expect(down(box())).toBe(true);
  });
  it("on Apple platforms Mod is Command: Meta+ArrowDown binds and the hint is ⌘↓", async () => {
    const own = Object.getOwnPropertyDescriptor(navigator, "platform");
    Object.defineProperty(navigator, "platform", {
      configurable: true,
      get: () => "MacIntel",
    });
    try {
      await unpinnedAtTop(skin);
      expect(hint()!.textContent).toBe("⌘↓");
      expect(latestButton()!.getAttribute("aria-keyshortcuts")).toBe(
        "Meta+ArrowDown",
      );
      article("m1").focus();
      expect(down(article("m1"))).toBe(true);
      deliverLayout();
      expect(latest()).not.toBeNull();
      expect(down(article("m1"), { metaKey: true })).toBe(false);
      deliverLayout();
      expect(latest()).toBeNull();
    } finally {
      if (own) Object.defineProperty(navigator, "platform", own);
      else Reflect.deleteProperty(navigator, "platform");
    }
  });
  it("the binding does nothing inside the composer or another field, or while a modal drawer is open", async () => {
    await chat(many(10), {
      ...skin,
      conversations: [{ id: "a", title: "First" }],
    });
    await user("wheel", -1000);
    advanceGesture(200);
    deliverLayout();
    const composer = screen.getByRole("textbox", { name: "Message" });
    composer.focus();
    expect(down(composer)).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: english["chat.outline"] }),
    );
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const filter = screen.getByRole("searchbox", {
      name: english["chat.outlineFilter"],
    });
    filter.focus();
    expect(down(filter)).toBe(true);
    deliverLayout();
    expect(geometry.top()).toBe(0);
    expect(latestButton()).not.toBeNull();
    // Narrow, with the conversation drawer open.
    const root = document.querySelector<HTMLElement>(".waypoint")!;
    Object.defineProperty(root, "getBoundingClientRect", {
      configurable: true,
      value: () => DOMRect.fromRect({ width: 300, height: 600 }),
    });
    act(() => {
      notifyResize();
    });
    fireEvent.click(screen.getByRole("button", { name: english["chat.rail"] }));
    deliverLayout();
    const dialog = document.querySelector('[aria-modal="true"]')!;
    expect(dialog).not.toBeNull();
    const inside = document.activeElement!;
    expect(dialog.contains(inside)).toBe(true);
    expect(down(inside)).toBe(true);
    deliverLayout();
    expect(geometry.top()).toBe(0);
    expect(latestButton()).not.toBeNull();
  });
  it.each(["listbox", "grid", "slider", "spinbutton", "combobox"])(
    "the binding does nothing, and its hint is hidden, inside a %s, which keeps its own keys",
    async (role) => {
      await unpinnedAtTop({
        ...skin,
        quota: <div role={role} aria-label="Widget" tabIndex={0} />,
      });
      const widget = screen.getByRole(role, { name: "Widget" });
      expect(hint()!.hidden).toBe(false);
      act(() => widget.focus());
      expect(hint()!.hidden).toBe(true);
      expect(down(widget)).toBe(true);
      deliverLayout();
      expect(geometry.top()).toBe(0);
      expect(latestButton()).not.toBeNull();
    },
  );
  it("the binding does nothing when something inside the chat already handled the key", async () => {
    await unpinnedAtTop({
      ...skin,
      quota: (
        <button type="button" onKeyDown={(event) => event.preventDefault()}>
          Handles its keys
        </button>
      ),
    });
    const own = screen.getByRole("button", { name: "Handles its keys" });
    own.focus();
    expect(down(own)).toBe(false);
    deliverLayout();
    expect(geometry.top()).toBe(0);
    expect(latestButton()).not.toBeNull();
  });
  it("the hint is hidden while focus is in a field, where the key does nothing, and shown again when it leaves", async () => {
    await unpinnedAtTop(skin);
    expect(hint()!.hidden).toBe(false);
    const composer = screen.getByRole("textbox", { name: "Message" });
    act(() => composer.focus());
    expect(hint()!.hidden).toBe(true);
    act(() => article("m1").focus());
    expect(hint()!.hidden).toBe(false);
    act(() => composer.focus());
    act(() => composer.blur());
    expect(hint()!.hidden).toBe(false);
  });
  it("shortcuts.latest false removes the binding, the hint and aria-keyshortcuts", async () => {
    await unpinnedAtTop({ ...skin, shortcuts: { latest: false } });
    expect(hint()).toBeNull();
    expect(latestButton()!.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(latestButton()!.hasAttribute("aria-describedby")).toBe(false);
    article("m1").focus();
    expect(down(article("m1"))).toBe(true);
    deliverLayout();
    expect(geometry.top()).toBe(0);
  });
  it("a focused field that is removed leaves the hint hidden only until focus next comes into the chat", async () => {
    function Removable() {
      const [shown, setShown] = useState(true);
      return shown ? (
        <input
          aria-label="Host field"
          onKeyDown={(event) => {
            if (event.key === "Escape") setShown(false);
          }}
        />
      ) : null;
    }
    await unpinnedAtTop({ ...skin, quota: <Removable /> });
    const field = screen.getByRole("textbox", { name: "Host field" });
    act(() => field.focus());
    expect(hint()!.hidden).toBe(true);
    act(() => {
      fireEvent.keyDown(field, { key: "Escape" });
    });
    expect(screen.queryByRole("textbox", { name: "Host field" })).toBeNull();
    expect(hint()!.hidden).toBe(true);
    act(() => article("m1").focus());
    expect(hint()!.hidden).toBe(false);
  });
  it("an unreadable shortcuts.latest binds nothing and says so, outside production", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await unpinnedAtTop({ ...skin, shortcuts: { latest: "Cmd+ArrowDown" } });
      expect(hint()).toBeNull();
      expect(latestButton()!.hasAttribute("aria-keyshortcuts")).toBe(false);
      const said = warn.mock.calls.filter((call) =>
        String(call[0]).includes("Cmd+ArrowDown"),
      );
      expect(said).toHaveLength(1);
      expect(String(said[0]![0])).toContain("shortcuts.latest");
    } finally {
      warn.mockRestore();
    }
  });
  it("a custom shortcuts.latest binds and is the hint", async () => {
    await unpinnedAtTop({ ...skin, shortcuts: { latest: "Alt+End" } });
    expect(hint()!.textContent).toBe("Alt+End");
    expect(latestButton()!.getAttribute("aria-keyshortcuts")).toBe("Alt+End");
    article("m1").focus();
    expect(down(article("m1"))).toBe(true);
    expect(fireEvent.keyDown(article("m1"), { key: "End", altKey: true })).toBe(
      false,
    );
    deliverLayout();
    expect(latest()).toBeNull();
  });
  it("Back to latest carries aria-keyshortcuts once, and the hint beside it, outside the button, is not said again", async () => {
    await unpinnedAtTop(skin);
    const button = screen.getByRole("button", {
      name: english["chat.latest"],
      description: "",
    });
    expect(button).toBe(latestButton());
    expect(button.getAttribute("aria-keyshortcuts")).toBe("Control+ArrowDown");
    expect(button.hasAttribute("aria-describedby")).toBe(false);
    expect(button.contains(hint())).toBe(false);
    expect(hint()!.getAttribute("aria-hidden")).toBe("true");
    expect(button.textContent).toBe(english["chat.latest"]);
  });
  it("the hint's words come from chat.latestShortcut", async () => {
    const en = createFormatter("en");
    await unpinnedAtTop({
      ...skin,
      format: ((key, values) =>
        key === "chat.latestShortcut"
          ? `Press ${String(values?.keys)}`
          : en(key, values)) as typeof en,
    });
    expect(hint()!.textContent).toBe("Press Ctrl+↓");
  });
});

describe("the shortcut hint's message", () => {
  it("in English and Simplified Chinese is the keys alone", () => {
    expect(
      createFormatter("en")("chat.latestShortcut", { keys: "Ctrl+↓" }),
    ).toBe("Ctrl+↓");
    expect(
      createFormatter("zh-CN")("chat.latestShortcut", { keys: "⌘↓" }),
    ).toBe("⌘↓");
  });
});

describe("exact latest combinations", () => {
  const hint = () =>
    document.querySelector<HTMLElement>("[data-shortcut-hint]");
  const press = (
    target: Element,
    key: string,
    modifiers: KeyboardEventInit = {},
  ) => fireEvent.keyDown(target, { key, ...modifiers });
  const setup = async (
    shortcuts?: WaypointChatProps["shortcuts"],
    quota?: React.ReactNode,
  ) => {
    const h = await unpinnedAtTop({ shortcuts, quota });
    act(() => article("m1").focus());
    return h;
  };
  const stays = () => {
    deliverLayout();
    expect(geometry.top()).toBe(0);
    expect(latest()).not.toBeNull();
  };
  it("latestMatchesExactCombinationWhenUnpinned", async () => {
    await setup({ latest: "Ctrl+Alt+k" });
    expect(press(article("m1"), "k", { ctrlKey: true, altKey: true })).toBe(
      false,
    );
    deliverLayout();
    expect(geometry.end()).toBe(0);
    expect(document.activeElement).toBe(box());
    expect(latest()).toBeNull();
    expect(press(box(), "k", { ctrlKey: true, altKey: true })).toBe(true);
  });
  it("latestLeavesPinnedTranscriptKeysUnconsumed", async () => {
    // Keyboard ownership does not depend on lazy message formatting.
    await chat(many(10), { shortcuts: { latest: "Ctrl+Alt+k" } }, false);
    await user("wheel", -1000);
    expect(latest()).not.toBeNull();
    await user("wheel", 1000);
    expect(geometry.end()).toBe(0);
    expect(latest()).toBeNull();
    const focusedMessage = article("m10");
    act(() => focusedMessage.focus());
    expect(document.activeElement).toBe(focusedMessage);
    const scrollTop = geometry.top();
    geometry.behaviors.length = 0;

    expect(press(focusedMessage, "k", { ctrlKey: true, altKey: true })).toBe(
      true,
    );
    deliverLayout();
    expect(document.activeElement).toBe(focusedMessage);
    expect(geometry.top()).toBe(scrollTop);
    expect(geometry.behaviors).toEqual([]);
  });
  it("latestRejectsExtraModifiers", async () => {
    await setup({ latest: "k" });
    for (const modifier of ["ctrlKey", "altKey", "shiftKey", "metaKey"]) {
      expect(press(article("m1"), "k", { [modifier]: true })).toBe(true);
      stays();
      expect(document.activeElement).toBe(article("m1"));
    }
  });
  it("latestRejectsMissingModifiers", async () => {
    await setup({ latest: "Ctrl+Alt+k" });
    for (const modifiers of [{}, { ctrlKey: true }, { altKey: true }]) {
      expect(press(article("m1"), "k", modifiers)).toBe(true);
      stays();
    }
  });
  it("latestResolvesModAndAccessibleHintForPlatform", async () => {
    for (const platform of ["MacIntel", "Linux x86_64"]) {
      const own = Object.getOwnPropertyDescriptor(navigator, "platform");
      Object.defineProperty(navigator, "platform", {
        configurable: true,
        get: () => platform,
      });
      try {
        await setup();
        const apple = platform === "MacIntel";
        expect(latest()!.getAttribute("aria-keyshortcuts")).toBe(
          apple ? "Meta+ArrowDown" : "Control+ArrowDown",
        );
        expect(hint()!.textContent).toBe(apple ? "⌘↓" : "Ctrl+↓");
        expect(
          press(article("m1"), "ArrowDown", {
            ctrlKey: apple,
            metaKey: !apple,
          }),
        ).toBe(true);
        stays();
        expect(
          press(article("m1"), "ArrowDown", { ctrlKey: true, metaKey: true }),
        ).toBe(true);
        stays();
        expect(
          press(article("m1"), "ArrowDown", {
            ctrlKey: !apple,
            metaKey: apple,
          }),
        ).toBe(false);
        deliverLayout();
        expect(geometry.end()).toBe(0);
        cleanup();
      } finally {
        if (own) Object.defineProperty(navigator, "platform", own);
        else Reflect.deleteProperty(navigator, "platform");
      }
    }
  });
  it("latestPreservesEnterOwnershipAndFocusPrecedence", async () => {
    await setup();
    expect(press(article("m1"), "Enter")).toBe(true);
    stays();
    cleanup();
    const { client } = await setup({ latest: "Enter" });
    const composer = screen.getByRole("textbox", { name: "Message" });
    await act(async () => {
      await client.setDraft("Enter draft");
      composer.focus();
    });
    await act(async () => {
      expect(press(composer, "Enter")).toBe(false);
      await Promise.resolve();
    });
    expect(client.getSnapshot().draft).toBe("");
    stays();
    act(() => article("m1").focus());
    expect(press(article("m1"), "Enter")).toBe(false);
    deliverLayout();
    expect(latest()).toBeNull();
    cleanup();
    await setup({ latest: "Enter", focusComposer: "Enter" });
    expect(press(article("m1"), "Enter")).toBe(false);
    stays();
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Message" }),
    );
  });
  it("latestPreservesShiftEnterInput", async () => {
    const { client } = await setup({ latest: "Shift+Enter" });
    const composer = screen.getByRole("textbox", { name: "Message" });
    await act(async () => {
      await client.setDraft("Newline draft");
      composer.focus();
    });
    expect(press(composer, "Enter", { shiftKey: true })).toBe(true);
    expect(client.getSnapshot().draft).toBe("Newline draft");
    stays();
    act(() => article("m1").focus());
    expect(press(article("m1"), "Enter", { shiftKey: true })).toBe(false);
    deliverLayout();
    expect(latest()).toBeNull();
  });
  it("latestIgnoresComposition", async () => {
    await setup({ latest: "Alt+k" });
    for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
      expect(press(article("m1"), "k", { altKey: true, ...composition })).toBe(
        true,
      );
      stays();
      expect(document.activeElement).toBe(article("m1"));
    }
  });
  it("latestRequiresOwnedEventAndFocus", async () => {
    await setup(
      { global: true, latest: "Alt+k" },
      createPortal(<button>Portalled target</button>, document.body),
    );
    const own = article("m1");
    const portal = screen.getByRole("button", { name: "Portalled target" });
    const host = document.createElement("button");
    document.body.append(host);
    try {
      act(() => host.focus());
      expect(press(own, "k", { altKey: true })).toBe(true);
      stays();
      act(() => own.focus());
      expect(press(host, "k", { altKey: true })).toBe(true);
      expect(press(portal, "k", { altKey: true })).toBe(true);
      stays();
      expect(document.activeElement).toBe(own);
      const other = createWaypointClient(config());
      await other.ready;
      const view = render(<WaypointChat client={other} />);
      const otherComposer = view
        .getAllByRole("textbox", { name: "Message" })
        .at(-1)!;
      act(() => otherComposer.focus());
      expect(press(own, "k", { altKey: true })).toBe(true);
      stays();
      expect(document.activeElement).toBe(otherComposer);
    } finally {
      host.remove();
    }
  });
  it("latestLeavesEditableFieldsAndWidgetsAlone", async () => {
    await setup({ latest: "Alt+k" });
    const root = document.querySelector<HTMLElement>(".waypoint")!;
    const composer = screen.getByRole("textbox", { name: "Message" });
    const fields: HTMLElement[] = [composer];
    for (const tag of ["input", "textarea", "select", "div", "span"]) {
      const element = document.createElement(tag);
      element.tabIndex = 0;
      if (tag === "div") element.setAttribute("contenteditable", "true");
      if (tag === "span") element.setAttribute("role", "grid");
      root.append(element);
      fields.push(element);
    }
    for (const field of fields) {
      act(() => field.focus());
      expect(press(field, "k", { altKey: true })).toBe(true);
      stays();
      expect(document.activeElement).toBe(field);
      expect(hint()!.hidden).toBe(true);
    }
  });
  it("latestRespectsModalDrawer", async () => {
    await unpinnedAtTop({
      shortcuts: { latest: "Alt+k" },
      conversations: [{ id: "a", title: "First" }],
    });
    const root = document.querySelector<HTMLElement>(".waypoint")!;
    Object.defineProperty(root, "getBoundingClientRect", {
      configurable: true,
      value: () => DOMRect.fromRect({ width: 300, height: 600 }),
    });
    act(() => notifyResize());
    act(() => article("m1").focus());
    fireEvent.click(screen.getByRole("button", { name: english["chat.rail"] }));
    deliverLayout();
    const dialog = document.querySelector('[aria-modal="true"]')!;
    const inside = document.activeElement!;
    expect(dialog.contains(inside)).toBe(true);
    expect(press(inside, "k", { altKey: true })).toBe(true);
    expect(press(article("m1"), "k", { altKey: true })).toBe(true);
    stays();
    expect(document.activeElement).toBe(inside);
  });
  it("latestDisablesInvalidBindingAndHint", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const production of [false, true]) {
        vi.stubEnv("NODE_ENV", production ? "production" : "test");
        for (const binding of ["Cmd+k", "Alt+"]) {
          warn.mockClear();
          await setup({ latest: binding });
          expect(press(article("m1"), "k", { altKey: true })).toBe(true);
          stays();
          expect(latest()!.hasAttribute("aria-keyshortcuts")).toBe(false);
          expect(hint()).toBeNull();
          if (production) expect(warn).not.toHaveBeenCalled();
          else
            expect(
              warn.mock.calls.some(([text]) =>
                String(text).includes("shortcuts.latest"),
              ),
            ).toBe(true);
          fireEvent.click(latest()!);
          deliverLayout();
          expect(latest()).toBeNull();
          cleanup();
        }
      }
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
    }
  });
  it("latestHonorsDisabledBindingWithoutDisablingButton", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await setup({ latest: false });
      expect(press(article("m1"), "ArrowDown", { ctrlKey: true })).toBe(true);
      stays();
      expect(latest()!.hasAttribute("aria-keyshortcuts")).toBe(false);
      expect(hint()).toBeNull();
      expect(warn).not.toHaveBeenCalled();
      expect(press(article("m1"), "/")).toBe(false);
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Message" }),
      );
      fireEvent.click(latest()!);
      deliverLayout();
      expect(latest()).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });
});

it("focus-not-obscured: browser measurement cleanup on throw", async () => {
  await chat(many(10));
  const box = geometry.box();
  const article = box.querySelector<HTMLElement>("article[data-message-id]")!;
  const before = document.body.childElementCount;
  const computed = window.getComputedStyle.bind(window);
  let measuring: HTMLElement | null = null;
  let connectedAtFailure = false;
  const spy = vi
    .spyOn(window, "getComputedStyle")
    .mockImplementation((element, pseudo) => {
      if (element === box) {
        const style = computed(element, pseudo);
        Object.defineProperty(style, "scrollPaddingTop", {
          configurable: true,
          value: "min(10%, 60px)",
        });
        return style;
      }
      if (document.body.contains(element) && !box.contains(element)) {
        measuring = element.parentElement;
        connectedAtFailure = !!measuring?.isConnected;
        throw new Error("measurement failure");
      }
      return computed(element, pseudo);
    });
  try {
    expect(() => messagePosition(box, article)).toThrow("measurement failure");
    expect(connectedAtFailure).toBe(true);
    expect(measuring).not.toBeNull();
    expect((measuring as HTMLElement | null)?.isConnected).toBe(false);
    expect(document.body.childElementCount).toBe(before);
  } finally {
    spy.mockRestore();
  }
});
