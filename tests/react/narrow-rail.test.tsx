// @vitest-environment jsdom
// The narrow conversation list (Table N): below 40rem of container width
// the rail moves behind a toggle into a drawer whose focus is guarded like
// the chat's other drawers; a choice there returns focus to the toggle at
// once and, once the switch's own read loads, to the composer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { WaypointChat } from "../../src/react/index";
import { antdPrimitives } from "../../src/skin-antd/index";
import { english } from "../../src/react/i18n";
import { keptOrigins } from "../../src/react/focus";
import { createWaypointClient } from "../../src/core/client";
import type { Conversation } from "../../src/protocol/generated";
import type { PartProps } from "../../src/react/index";
import { config } from "../support/client";
import {
  installResizeObserver,
  notifyResize,
} from "../support/transcript-geometry";

let restore: () => void;
beforeEach(() => {
  restore = installResizeObserver();
});
afterEach(() => {
  cleanup();
  restore();
  document.body.innerHTML = "";
});
const skins: [string, object][] = [
  ["neutral", {}],
  ["antd", { primitives: antdPrimitives }],
];
const conversation = (id: string): Conversation =>
  ({ protocol: "1.0", id, title: id, messages: [] }) as Conversation;
let width = 300;
// The chat root measures `width` px; the layout pass is the observer.
const measure = async (next: number) => {
  width = next;
  act(() => {
    notifyResize();
  });
  await flushFocus();
};
async function chat(
  skin: object,
  read: (id: string) => Promise<Conversation> = async (id) => conversation(id),
  conversations: {
    id: string;
    title: string;
    parentConversationId?: string;
  }[] = [
    { id: "conversation-a", title: "First" },
    { id: "conversation-b", title: "Second" },
  ],
  props: object = {},
) {
  const base = config();
  const client = createWaypointClient({
    ...base,
    conversationId: "conversation-a",
    transport: { ...base.transport, read },
  });
  await client.ready;
  render(
    <WaypointChat
      client={client}
      {...skin}
      conversations={conversations}
      {...props}
    />,
  );
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const root = document.querySelector<HTMLElement>(".waypoint")!;
  Object.defineProperty(root, "getBoundingClientRect", {
    configurable: true,
    value: () => DOMRect.fromRect({ width, height: 600 }),
  });
  return client;
}
const toggle = () =>
  screen.queryByRole("button", { name: english["chat.rail"] });
const pageRail = () =>
  document.querySelector('nav[aria-label="' + english["chat.rail"] + '"]');
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const composer = () => screen.getByRole("textbox", { name: "Message" });
const flushFocus = () =>
  act(async () => {
    await Promise.resolve();
  });
function chooseConversation(
  client: ReturnType<typeof createWaypointClient>,
  choice: HTMLElement,
): ReturnType<typeof client.switchConversation> {
  const switchTo = vi.spyOn(client, "switchConversation");
  const calls = switchTo.mock.calls.length;
  fireEvent.click(choice);
  expect(switchTo).toHaveBeenCalledTimes(calls + 1);
  const result = switchTo.mock.results[calls];
  if (result?.type !== "return")
    throw new Error("The choice did not start a switch");
  return result.value;
}

describe.each(skins)("the narrow conversation list (%s)", (_, skin) => {
  it("CK-N1 narrow: a toggle and no rail in the page; wide: the rail and no toggle", async () => {
    const client = await chat(skin);
    await measure(300);
    expect(toggle()).not.toBeNull();
    expect(toggle()!.getAttribute("aria-expanded")).toBe("false");
    expect(toggle()!.getAttribute("aria-controls")).toBeTruthy();
    expect(pageRail()).toBeNull();
    await measure(1000);
    expect(toggle()).toBeNull();
    expect(pageRail()).not.toBeNull();
    client.dispose();
  });
  it("CK-N3 the toggle opens the drawer with focus inside it", async () => {
    const client = await chat(skin);
    await measure(300);
    toggle()!.focus();
    fireEvent.click(toggle()!);
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect(toggle()!.getAttribute("aria-expanded")).toBe("true");
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    client.dispose();
  });
  it("CK-N4 a choice returns focus to the toggle at once, then the loaded switch moves it to the composer", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const reading = new Promise<void>((resolve) => (entered = resolve));
    const client = await chat(skin, async (id) => {
      if (id === "conversation-b") {
        entered();
        await held;
      }
      return conversation(id);
    });
    await measure(300);
    toggle()!.focus();
    fireEvent.click(toggle()!);
    await waitFor(() => expect(dialog()).not.toBeNull());
    const second = within(dialog()!).getByRole("button", { name: "Second" });
    second.focus();
    const switching = chooseConversation(client, second);
    await waitFor(() => expect(dialog()).toBeNull());
    await act(async () => {
      await reading;
    });
    expect(client.getSnapshot().conversation).toBeNull();
    expect(document.activeElement).toBe(toggle());
    await act(async () => {
      release();
      await switching;
    });
    expect(client.getSnapshot().conversation?.id).toBe("conversation-b");
    expect(document.activeElement).toBe(composer());
    client.dispose();
  });
  it("CK-N4 a choice whose read fails leaves focus on the toggle", async () => {
    const client = await chat(skin, async (id) => {
      if (id === "conversation-b") throw new Error("offline");
      return conversation(id);
    });
    await measure(300);
    toggle()!.focus();
    fireEvent.click(toggle()!);
    await waitFor(() => expect(dialog()).not.toBeNull());
    const second = within(dialog()!).getByRole("button", { name: "Second" });
    second.focus();
    const switching = chooseConversation(client, second);
    await act(async () => {
      await switching;
    });
    expect(document.activeElement).toBe(toggle());
    client.dispose();
  });
  it("CK-N6 a host switch while the drawer is open closes it and moves no focus into the new conversation", async () => {
    const client = await chat(skin);
    await measure(300);
    toggle()!.focus();
    fireEvent.click(toggle()!);
    await waitFor(() => expect(dialog()).not.toBeNull());
    await act(async () => {
      await client.switchConversation("conversation-b");
    });
    await waitFor(() => expect(dialog()).toBeNull());
    expect(document.activeElement).not.toBe(composer());
    client.dispose();
  });
  it("CK-N7 the current conversation is marked in the drawer and the page rail", async () => {
    const client = await chat(skin);
    await measure(300);
    fireEvent.click(toggle()!);
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect(
      within(dialog()!)
        .getByRole("button", { name: "First" })
        .getAttribute("aria-current"),
    ).toBe("page");
    client.dispose();
  });
  it("CK-N2 crossing to wide with focus in the drawer moves it to the same conversation in the page rail", async () => {
    const client = await chat(skin);
    await measure(300);
    toggle()!.focus();
    fireEvent.click(toggle()!);
    await waitFor(() => expect(dialog()).not.toBeNull());
    within(dialog()!).getByRole("button", { name: "Second" }).focus();
    await measure(1000);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(
      within(pageRail() as HTMLElement).getByRole("button", { name: "Second" }),
    );
    client.dispose();
  });
  it.each([
    ["the dialog itself, where opening put it", () => dialog()!],
    [
      "its Close control",
      () =>
        within(dialog()!).getByRole("button", { name: english["chat.close"] }),
    ],
  ])(
    "CK-N2 crossing to wide with focus on %s moves it to the page rail's navigation",
    async (_, target) => {
      const client = await chat(skin);
      await measure(300);
      toggle()!.focus();
      fireEvent.click(toggle()!);
      await waitFor(() => expect(dialog()).not.toBeNull());
      target().focus();
      expect(document.activeElement).toBe(target());
      await measure(1000);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(pageRail());
      client.dispose();
    },
  );
  it("CK-N4 choices from the drawer keep no focus origin behind", async () => {
    const client = await chat(skin);
    await measure(300);
    const before = keptOrigins(document);
    for (const name of ["Second", "First"]) {
      toggle()!.focus();
      fireEvent.click(toggle()!);
      await waitFor(() => expect(dialog()).not.toBeNull());
      const choice = within(dialog()!).getByRole("button", { name });
      choice.focus();
      const switching = chooseConversation(client, choice);
      await waitFor(() => expect(dialog()).toBeNull());
      await act(async () => {
        await switching;
      });
    }
    expect(keptOrigins(document)).toBe(before);
    client.dispose();
  });
  it("A11Y the composer shortcut does nothing while the drawer is open", async () => {
    const client = await chat(skin);
    await measure(300);
    toggle()!.focus();
    fireEvent.click(toggle()!);
    await waitFor(() => expect(dialog()).not.toBeNull());
    const inside = document.activeElement as HTMLElement;
    expect(dialog()!.contains(inside)).toBe(true);
    fireEvent.keyDown(inside, { key: "/" });
    expect(document.activeElement).toBe(inside);
    client.dispose();
  });
});

// Controls outside the open drawer, each of which must lie in an inert subtree.
const reachableOutside = () => {
  const own = dialog()!;
  return [
    ...document.body.querySelectorAll<HTMLElement>(
      "button, textarea, input, select, a[href], summary, [tabindex]",
    ),
  ].filter(
    (element) =>
      // The drawer's own ancestors are not outside it.
      !own.contains(element) &&
      !element.contains(own) &&
      !element.closest("[inert]"),
  );
};
describe.each(skins)(
  "the chat's drawer keeps the page behind it out of reach (%s)",
  (_, skin) => {
    it("A11Y while open nothing outside is reachable; on close all of it is, and focus is back on the toggle", async () => {
      const client = await chat(skin);
      await measure(300);
      toggle()!.focus();
      fireEvent.click(toggle()!);
      await waitFor(() => expect(dialog()).not.toBeNull());
      expect(reachableOutside()).toEqual([]);
      expect(dialog()!.closest("[inert]")).toBeNull();
      fireEvent.click(
        within(dialog()!).getByRole("button", { name: english["chat.close"] }),
      );
      await waitFor(() => expect(dialog()).toBeNull());
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      expect(document.querySelector("[inert]")).toBeNull();
      expect(document.activeElement).toBe(toggle());
      client.dispose();
    });
    it("A11Y Tab out to the browser's own controls and back leaves the way back to the toggle intact", async () => {
      const client = await chat(skin);
      await measure(300);
      toggle()!.focus();
      fireEvent.click(toggle()!);
      await waitFor(() => expect(dialog()).not.toBeNull());
      const inside = within(dialog()!).getByRole("button", { name: "Second" });
      inside.focus();
      // Past the last control of a modal, focus leaves the page for a moment.
      inside.blur();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      inside.focus();
      fireEvent.click(
        within(dialog()!).getByRole("button", { name: english["chat.close"] }),
      );
      await waitFor(() => expect(dialog()).toBeNull());
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      expect(document.activeElement).toBe(toggle());
      client.dispose();
    });
  },
);

// A host's own conversation list, given through a rail slot or a provider
// part: one item per id, each marked with its conversation id.
function hostRail(
  seen: PartProps<"rail">[],
  ids: (placement: string | undefined) => readonly string[] = () => [
    "conversation-a",
    "conversation-b",
  ],
) {
  return function HostRail(props: PartProps<"rail">) {
    seen.push(props);
    return (
      <ul aria-label="Host list">
        {ids(props.data?.placement).map((id) => (
          <li key={id} data-conversation-id={id}>
            <button type="button" onClick={() => props.onChoose?.()}>
              {"Host " + id}
            </button>
          </li>
        ))}
      </ul>
    );
  };
}
const hostItem = (id: string, within: ParentNode = document) =>
  within.querySelector<HTMLElement>(`[data-conversation-id="${id}"] button`);
async function openDrawer() {
  toggle()!.focus();
  fireEvent.click(toggle()!);
  await waitFor(() => expect(dialog()).not.toBeNull());
}
async function widen() {
  await measure(1000);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

describe.each(skins)("a host's rail in the narrow drawer (%s)", (_, skin) => {
  it("a rail slot draws the narrow drawer's list, given placement drawer and onChoose", async () => {
    const seen: PartProps<"rail">[] = [];
    const client = await chat(skin, undefined, undefined, {
      slots: { rail: hostRail(seen) },
    });
    await measure(300);
    await openDrawer();
    expect(
      within(dialog()!).getByRole("list", { name: "Host list" }),
    ).toBeTruthy();
    expect(
      within(dialog()!).queryByRole("button", { name: "Second" }),
    ).toBeNull();
    const drawer = seen.filter((props) => props.data?.placement === "drawer");
    expect(drawer.length).toBeGreaterThan(0);
    for (const props of drawer) {
      expect(Object.keys(props.data!).sort()).toEqual(["placement"]);
      expect(typeof props.onChoose).toBe("function");
    }
    client.dispose();
  });
  it("onChoose from a rail slot closes the drawer and returns focus to the toggle", async () => {
    const client = await chat(skin, undefined, undefined, {
      slots: { rail: hostRail([]) },
    });
    await measure(300);
    await openDrawer();
    const item = hostItem("conversation-b", dialog()!)!;
    item.focus();
    fireEvent.click(item);
    await waitFor(() => expect(dialog()).toBeNull());
    expect(document.activeElement).toBe(toggle());
    client.dispose();
  });
  it("a rail slot with no conversations and no source still shows the narrow toggle", async () => {
    const client = await chat(skin, undefined, [], {
      slots: { rail: hostRail([]) },
    });
    await measure(300);
    expect(toggle()).not.toBeNull();
    await openDrawer();
    expect(
      within(dialog()!).getByRole("list", { name: "Host list" }),
    ).toBeTruthy();
    client.dispose();
  });
  it("a provider parts.rail replacement is used in the drawer too", async () => {
    const seen: PartProps<"rail">[] = [];
    const client = await chat(skin, undefined, undefined, {
      parts: { rail: hostRail(seen) },
    });
    await measure(300);
    await openDrawer();
    expect(
      within(dialog()!).getByRole("list", { name: "Host list" }),
    ).toBeTruthy();
    expect(seen.some((props) => props.data?.placement === "drawer")).toBe(true);
    client.dispose();
  });
  it("with only provider parts.rail, data-has-rail is set and the narrow toggle shows", async () => {
    const client = await chat(skin, undefined, [], {
      parts: { rail: hostRail([]) },
    });
    await measure(1000);
    expect(
      document.querySelector(".wp-shell")!.hasAttribute("data-has-rail"),
    ).toBe(true);
    await measure(300);
    expect(toggle()).not.toBeNull();
    client.dispose();
  });
  it("the wide rail slot is given placement aside and no onChoose", async () => {
    const seen: PartProps<"rail">[] = [];
    const client = await chat(skin, undefined, undefined, {
      slots: { rail: hostRail(seen) },
    });
    await measure(1000);
    expect(seen.length).toBeGreaterThan(0);
    for (const props of seen) {
      expect(props.data).toEqual({ placement: "aside" });
      expect(Object.keys(props.data!).sort()).toEqual(["placement"]);
      expect(props.onChoose).toBeUndefined();
    }
    client.dispose();
  });
  it("widening with focus in a host's drawer list keeps focus on the same conversation's item in the wide host rail", async () => {
    const client = await chat(skin, undefined, undefined, {
      slots: { rail: hostRail([]) },
    });
    await measure(300);
    await openDrawer();
    hostItem("conversation-b", dialog()!)!.focus();
    await widen();
    expect(dialog()).toBeNull();
    const wide = document.querySelector<HTMLElement>(
      '.wp-shell > [data-part="rail"]',
    )!;
    expect(document.activeElement).toBe(hostItem("conversation-b", wide));
    client.dispose();
  });
  it.each([
    [
      "an item that is gone from the wide rail",
      (placement: string | undefined) =>
        placement === "drawer" ? ["conversation-c"] : ["conversation-a"],
      "conversation-c",
    ],
  ])(
    "widening with focus on %s moves focus to the wide rail's first focusable element",
    async (_, ids, focused) => {
      const client = await chat(skin, undefined, undefined, {
        slots: { rail: hostRail([], ids) },
      });
      await measure(300);
      await openDrawer();
      hostItem(focused, dialog()!)!.focus();
      await widen();
      const wide = document.querySelector<HTMLElement>(
        '.wp-shell > [data-part="rail"]',
      )!;
      expect(document.activeElement).toBe(hostItem("conversation-a", wide));
      client.dispose();
    },
  );
  it("widening with focus in a host list without data-conversation-id moves focus to the wide rail's first focusable element", async () => {
    const plain = (props: PartProps<"rail">) => (
      <div>
        <button type="button" onClick={() => props.onChoose?.()}>
          {"Plain " + (props.data?.placement ?? "")}
        </button>
      </div>
    );
    const client = await chat(skin, undefined, undefined, {
      slots: { rail: plain },
    });
    await measure(300);
    await openDrawer();
    within(dialog()!).getByRole("button", { name: "Plain drawer" }).focus();
    await widen();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Plain aside" }),
    );
    client.dispose();
  });
  it.each([
    ["a nav", undefined],
    ["a nav styled with the built-in list's class", "wp-rail"],
  ])(
    "widening with focus in a host list drawn as %s moves focus to the nav's first focusable element, never the body",
    async (_, className) => {
      const navRail = (props: PartProps<"rail">) => (
        <nav aria-label="Host conversations" className={className}>
          <button type="button">
            {"Nav " + (props.data?.placement ?? "")}
          </button>
        </nav>
      );
      const client = await chat(skin, undefined, undefined, {
        slots: { rail: navRail },
      });
      await measure(300);
      await openDrawer();
      within(dialog()!).getByRole("button", { name: "Nav drawer" }).focus();
      await widen();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Nav aside" }),
      );
      client.dispose();
    },
  );
  it("widening with focus in a host list when the wide rail has nothing focusable moves focus to the transcript box", async () => {
    const sometimes = (props: PartProps<"rail">) =>
      props.data?.placement === "drawer" ? (
        <button type="button">Only in the drawer</button>
      ) : (
        <p>No list here</p>
      );
    const client = await chat(skin, undefined, undefined, {
      slots: { rail: sometimes },
    });
    await measure(300);
    await openDrawer();
    within(dialog()!)
      .getByRole("button", { name: "Only in the drawer" })
      .focus();
    await widen();
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: english["chat.transcript"] }),
    );
    client.dispose();
  });
});
