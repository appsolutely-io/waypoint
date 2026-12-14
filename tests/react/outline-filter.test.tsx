// @vitest-environment jsdom
// The outline lists every message, mounted or not, so it is where a long
// conversation is searched: its filter matches the whole visible text of
// each message, not only the excerpt the outline shows, and keeps each
// message's own position in its label.
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { createFormatter, english } from "../../src/react/i18n";
import { EXCERPT_GRAPHEMES } from "../../src/react/excerpt";
import { WINDOW_FROM } from "../../src/react/windowing";
import { createWaypointClient } from "../../src/core/client";
import type { Conversation, Message } from "../../src/protocol/generated";
import { config } from "../support/client";
import { foldForSearch, SearchIndex } from "../../src/react/outline-search";

// Counts how often a message's visible text is projected.
const projected = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../src/react/markdown", async (original) => {
  const actual = await original<typeof import("../../src/react/markdown")>();
  return {
    ...actual,
    visibleText: (...args: Parameters<typeof actual.visibleText>) => {
      projected.count++;
      return actual.visibleText(...args);
    },
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const long = `${"word ".repeat(EXCERPT_GRAPHEMES)}needle at the end`;
const twelve = Array.from({ length: 12 }, (_, index) =>
  index === 4 ? long : `Message about **apples** ${index + 1}`,
);
const conversation = (contents: readonly string[]) =>
  contents.map(
    (content, index) =>
      ({
        id: `m${index + 1}`,
        role: index % 2 ? "assistant" : "user",
        content,
        blocks: [],
        createdAt: index,
        status: "completed",
      }) as Message,
  );

async function chat(
  contents: readonly string[] = twelve,
  beforeOpen?: () => void,
  props: object = {},
) {
  const messages = conversation(contents);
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
  render(<WaypointChat client={client} {...props} />);
  // A long conversation mounts only a window of its messages.
  const mounted = contents.length > 12 ? 1 : contents.length;
  await waitFor(
    () =>
      expect(
        document.querySelectorAll(".wp-markdown").length,
      ).toBeGreaterThanOrEqual(mounted),
    { timeout: 30_000 },
  );
  beforeOpen?.();
  await act(async () => {
    screen.getByRole("button", { name: english["chat.outline"] }).click();
  });
  await waitFor(
    () =>
      expect(document.querySelectorAll("[data-outline-link]")).toHaveLength(
        contents.length,
      ),
    { timeout: 30_000 },
  );
  return client;
}
const links = () =>
  [...document.querySelectorAll("[data-outline-link]")].map((link) =>
    link.getAttribute("data-outline-link"),
  );
const filter = () =>
  screen.getByRole("searchbox", { name: english["chat.outlineFilter"] });
const status = () =>
  document.querySelector("nav[data-outline] [role=status]")?.textContent ?? "";

it("simultaneous outlines retain their own matches under different filters", async () => {
  const make = (text: string) => {
    const base = config();
    return createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: conversation([text, "Unrelated message"]),
        }),
      },
    });
  };
  const first = make("alpha matching row");
  const second = make("beta matching row");
  try {
    await Promise.all([first.ready, second.ready]);
    await import("../../src/react/transcript-outline");
    await import("../../src/react/markdown");
    render(
      <>
        <section aria-label="First chat">
          <WaypointChat client={first} />
        </section>
        <section aria-label="Second chat">
          <WaypointChat client={second} />
        </section>
      </>,
    );
    const a = within(screen.getByRole("region", { name: "First chat" }));
    const b = within(screen.getByRole("region", { name: "Second chat" }));
    await act(async () => {
      a.getByRole("button", {
        name: english["chat.outline"],
      }).click();
      b.getByRole("button", {
        name: english["chat.outline"],
      }).click();
    });
    const outlineA = within(
      a.getByRole("navigation", { name: english["chat.outline"] }),
    );
    const outlineB = within(
      b.getByRole("navigation", { name: english["chat.outline"] }),
    );
    fireEvent.change(outlineA.getByRole("searchbox"), {
      target: { value: "alpha" },
    });
    fireEvent.change(outlineB.getByRole("searchbox"), {
      target: { value: "beta" },
    });
    await waitFor(() => {
      expect(
        outlineA.queryAllByRole("link"),
        "the first outline must retain its matching row",
      ).toHaveLength(1);
      expect(
        outlineB.queryAllByRole("link"),
        "the second outline must retain its matching row",
      ).toHaveLength(1);
    });
    expect(
      outlineA.queryAllByRole("link"),
      "the first outline must retain its matching row",
    ).toHaveLength(1);
    expect(outlineA.getByRole("link").textContent).toContain(
      "alpha matching row",
    );
    expect(outlineB.queryAllByRole("link")).toHaveLength(1);
    expect(outlineB.getByRole("link").textContent).toContain(
      "beta matching row",
    );
  } finally {
    cleanup();
    first.dispose();
    second.dispose();
  }
});

it("the transcript windows only from about 500 messages", () => {
  expect(WINDOW_FROM).toBe(500);
});

// The filter applies once typing pauses, and says what matched once every
// text is made.
const type = async (value: string) => {
  fireEvent.change(filter(), { target: { value } });
  await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
  await waitFor(() =>
    expect(status()).not.toBe(english["chat.outlineSearching"]),
  );
};

it("filters the outline by each message's whole visible text", async () => {
  const client = await chat();
  await type("NEEDLE");
  expect(links()).toEqual(["m5"]);
  // The label keeps the message's place among all of them.
  expect(
    document.querySelector('[data-outline-link="m5"]')!.textContent,
  ).toContain("message 5");
  expect(status()).toBe("1 message matches");
  await type("apples 1");
  expect(links()).toEqual(["m1", "m10", "m11", "m12"]);
  expect(status()).toBe("4 messages match");
  // Markup is not text: the asterisks around "apples" are not shown.
  await type("**");
  expect(links()).toEqual([]);
  expect(status()).toBe("No messages match");
  await type("");
  expect(links()).toHaveLength(12);
  expect(status()).toBe("");
  client.dispose();
});

it("a filtered result still reaches its message", async () => {
  const client = await chat();
  await type("needle");
  const link = document.querySelector<HTMLElement>('[data-outline-link="m5"]')!;
  link.focus();
  await act(async () => {
    link.click();
  });
  expect(document.activeElement?.getAttribute("data-message-id")).toBe("m5");
  client.dispose();
});

it("the first keystroke at 5,000 messages does a bounded amount of work", async () => {
  const contents = Array.from(
    { length: 5000 },
    (_, index) =>
      `## Message ${index}\n\nSome **markdown** about item ${index}, with [a link](https://example.com/${index}).`,
  );
  const client = await chat(contents);
  projected.count = 0;
  const folds = vi.spyOn(String.prototype, "toLocaleLowerCase");
  fireEvent.change(filter(), { target: { value: "item 4242" } });
  // The keystroke itself projects and folds a bounded number of texts.
  expect(projected.count).toBeLessThanOrEqual(64);
  expect(folds.mock.calls.length).toBeLessThanOrEqual(64);
  folds.mockRestore();
  await waitFor(() => expect(status()).toBe("1 message matches"), {
    timeout: 30_000,
  });
  expect(links()).toEqual(["m4243"]);
  client.dispose();
}, 120_000);

it("says it is searching while the texts are made, with the matches so far", async () => {
  // Idle work runs only when the test lets it.
  const idle: ((deadline: IdleDeadline) => void)[] = [];
  const client = await chat(twelve, () => {
    vi.stubGlobal("requestIdleCallback", (run: (d: IdleDeadline) => void) => {
      idle.push(run);
      return idle.length;
    });
    vi.stubGlobal("cancelIdleCallback", () => {});
  });
  fireEvent.change(filter(), { target: { value: "apples" } });
  await waitFor(() => expect(status()).toBe(english["chat.outlineSearching"]));
  expect(links()).toEqual([]);
  // Each slice makes the texts of the next messages, in conversation order:
  // one, plus one for each time the deadline still shows room.
  const slice = async (more: number) => {
    let room = more;
    await act(async () => {
      idle.shift()!({
        didTimeout: false,
        timeRemaining: () => (room-- > 0 ? 10 : 0),
      });
    });
  };
  await slice(3);
  // m1 to m4 are made and match; m5 (which does not match) and the
  // messages after it have no text yet, so none of them is listed.
  await waitFor(() => expect(links()).toEqual(["m1", "m2", "m3", "m4"]));
  expect(status()).toBe(english["chat.outlineSearching"]);
  await slice(2);
  // m5 is made now and does not match; m6 and m7 do, after the earlier ones.
  await waitFor(() =>
    expect(links()).toEqual(["m1", "m2", "m3", "m4", "m6", "m7"]),
  );
  expect(status()).toBe(english["chat.outlineSearching"]);
  while (idle.length)
    await act(async () => {
      idle.shift()!({ didTimeout: false, timeRemaining: () => 10 });
    });
  await waitFor(() => expect(status()).toBe("11 messages match"));
  expect(links()).toEqual([
    "m1",
    "m2",
    "m3",
    "m4",
    "m6",
    "m7",
    "m8",
    "m9",
    "m10",
    "m11",
    "m12",
  ]);
  client.dispose();
});

it("matches text whatever its normal form, accents and case", async () => {
  const client = await chat([
    "Caf\u0065\u0301 cr\u00e8me",
    "Die Stra\u00dfe",
    "Plain words",
  ]);
  await type("cafe");
  expect(links()).toEqual(["m1"]);
  await type("CAF\u00c9 CREME");
  expect(links()).toEqual(["m1"]);
  await type("STRASSE");
  expect(links()).toEqual(["m2"]);
  client.dispose();
});

it("finds the full visible text of a message that is not mounted, and reaches it", async () => {
  const contents = Array.from({ length: 600 }, (_, index) =>
    index === 299 ? long : `Message about item ${index + 1}`,
  );
  const client = await chat(contents);
  expect(document.querySelector('[data-message-id="m300"]')).toBeNull();
  await type("needle at the end");
  expect(links()).toEqual(["m300"]);
  const link = document.querySelector<HTMLElement>(
    '[data-outline-link="m300"]',
  )!;
  expect(link.textContent).toContain("message 300");
  link.focus();
  await act(async () => {
    link.click();
  });
  await waitFor(() =>
    expect(document.activeElement?.getAttribute("data-message-id")).toBe(
      "m300",
    ),
  );
  client.dispose();
}, 120_000);

it("clearing the filter lists every message at once", async () => {
  const client = await chat();
  await type("needle");
  expect(links()).toEqual(["m5"]);
  // Another query, cleared while its pause is still running.
  fireEvent.change(filter(), { target: { value: "apples 1" } });
  fireEvent.change(filter(), { target: { value: "" } });
  // No pause is waited for: the list and its status are restored now, and
  // stay so after the time that pause would have ended.
  expect(links()).toHaveLength(12);
  expect(status()).toBe("");
  await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
  expect(links()).toHaveLength(12);
  expect(status()).toBe("");
  client.dispose();
});

it("applies only the latest query once typing pauses, while texts are still being made", async () => {
  const idle: ((deadline: IdleDeadline) => void)[] = [];
  const client = await chat(twelve, () => {
    vi.stubGlobal("requestIdleCallback", (run: (d: IdleDeadline) => void) => {
      idle.push(run);
      return idle.length;
    });
    vi.stubGlobal("cancelIdleCallback", () => {});
  });
  const keystroke = (value: string) =>
    act(() => {
      fireEvent.change(filter(), { target: { value } });
    });
  const elapse = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    keystroke("needle");
    expect((filter() as HTMLInputElement).value).toBe("needle");
    elapse(100);
    keystroke("apples 1");
    // Each keystroke is in the field at once.
    expect((filter() as HTMLInputElement).value).toBe("apples 1");
    // Past the first keystroke's pause, short of the second's: the first
    // query was superseded, so nothing is applied.
    elapse(100);
    expect(status()).toBe("");
    expect(links()).toHaveLength(12);
    // The latest query applies once its own pause ends, without waiting for
    // the texts.
    elapse(100);
    expect(status()).toBe(english["chat.outlineSearching"]);
    expect(links()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
  while (idle.length)
    await act(async () => {
      idle.shift()!({ didTimeout: false, timeRemaining: () => 10 });
    });
  await waitFor(() => expect(status()).toBe("4 messages match"));
  expect(links()).toEqual(["m1", "m10", "m11", "m12"]);
  client.dispose();
});

// A host that formats its own text names the language the chat is shown in.
it("matches in the language the chat is shown in", async () => {
  const client = await chat(["ISPARTA is a city", "Plain words"], undefined, {
    locale: "tr",
    format: createFormatter("en"),
  });
  // Turkish capital I lowers to a dotless letter, in the text and the query.
  await type("\u0131sparta");
  expect(links()).toEqual(["m1"]);
  await type("isparta");
  expect(links()).toEqual([]);
  client.dispose();
});

it("matches the accents of Greek and Cyrillic text, whatever the normal form", async () => {
  const client = await chat([
    "\u0395\u03bb\u03bb\u03b7\u03bd\u03b9\u03ba\u03ac \u0386\u039b\u03a6\u0391",
    "\u0451\u043b\u043a\u0430 \u0438 \u0419\u043e\u0433\u0430",
    "\u0418\u0301 \u0433\u0440\u0435\u0447\u0435\u0441\u043a\u0438\u0439",
    "plain",
    "\uff37\uff49\uff44\uff45 form",
  ]);
  // Full-width letters in a message meet the ordinary ones typed.
  await type("wide form");
  expect(links()).toEqual(["m5"]);
  await type("\u03b1\u03bb\u03c6\u03b1");
  expect(links()).toEqual(["m1"]);
  await type("\u0391\u039b\u03a6\u03ac");
  expect(links()).toEqual(["m1"]);
  await type("\u0435\u043b\u043a\u0430");
  expect(links()).toEqual(["m2"]);
  await type("\u0419\u041e\u0413\u0410");
  expect(links()).toEqual(["m2"]);
  await type("\u0438\u043e\u0433\u0430");
  expect(links()).toEqual(["m2"]);
  // A decomposed accent in the text meets the plain letter.
  await type("\u0438 \u0433\u0440\u0435");
  expect(links()).toEqual(["m3"]);
  // A different letter is a different letter.
  await type("\u03b2\u03b7\u03c4\u03b1");
  expect(links()).toEqual([]);
  expect(foldForSearch("\u03ac", "el")).toBe(foldForSearch("\u03b1", "el"));
  expect(foldForSearch("\u0451", "ru")).toBe(foldForSearch("\u0435", "ru"));
  expect(foldForSearch("\u03b1", "el")).not.toBe(foldForSearch("\u03b2", "el"));
  client.dispose();
});

it("folds case in the chat's language", () => {
  expect(foldForSearch("\u0130stanbul", "tr")).toBe(
    foldForSearch("istanbul", "tr"),
  );
  expect(foldForSearch("Stra\u00dfe", "de")).toBe(
    foldForSearch("STRASSE", "de"),
  );
  expect(foldForSearch("Cafe\u0301", "fr")).toBe(
    foldForSearch("caf\u00e9", "fr"),
  );
  // Marks a script needs are kept: a virama is not an accent.
  expect(foldForSearch("\u0915\u094d\u0937", "hi")).not.toBe(
    foldForSearch("\u0915\u0937", "hi"),
  );
  expect(foldForSearch("  a\n\tb  ")).toBe("a b");
});

it("folds width, as a collator's base strength does", () => {
  expect(foldForSearch("\uff21\uff22\uff23 \uff11\uff12", "zh-Hans")).toBe(
    foldForSearch("abc 12", "zh-Hans"),
  );
  // Half-width kana with a voicing mark meet their full-width letter.
  expect(foldForSearch("\uff76\uff9e", "ja")).toBe(
    foldForSearch("\u30ac", "ja"),
  );
  // Han text is kept as it is.
  expect(foldForSearch("\u4f60\u597d", "zh-Hans")).toBe("\u4f60\u597d");
});

it("folds invalid tags with an explicit root locale regardless of the default", () => {
  const upper = String.prototype.toLocaleUpperCase;
  const lower = String.prototype.toLocaleLowerCase;
  const upperCase = vi
    .spyOn(String.prototype, "toLocaleUpperCase")
    .mockImplementation(function (
      this: string,
      locales?: Intl.LocalesArgument,
    ): string {
      return upper.call(this, locales ?? "tr");
    });
  const lowerCase = vi
    .spyOn(String.prototype, "toLocaleLowerCase")
    .mockImplementation(function (
      this: string,
      locales?: Intl.LocalesArgument,
    ): string {
      return lower.call(this, locales ?? "tr");
    });
  expect("I".toLocaleLowerCase()).toBe("ı");
  expect(foldForSearch("Istanbul", "zh_CN")).toBe("istanbul");
  expect(upperCase).toHaveBeenLastCalledWith("und");
  expect(lowerCase).toHaveBeenLastCalledWith("und");
  expect(foldForSearch("Istanbul", "tr")).toBe("ıstanbul");
  expect(upperCase).toHaveBeenLastCalledWith("tr");
  expect(lowerCase).toHaveBeenLastCalledWith("tr");
});

// The index is rebuilt whenever an input of its texts changes: a message's
// version, the chat's language, or the parser becoming ready. Until it is
// whole again it says "Searching…", never "No messages match".
describe("the search index is rebuilt on every input it depends on", () => {
  const shown = (id: string, content: string) => ({
    id,
    source: content,
    message: content,
  });
  const drain = async () => {
    for (let slice = 0; slice < 20; slice++)
      await new Promise((resolve) => setTimeout(resolve, 0));
  };
  it("a changed policy with the same messages makes the index incomplete", async () => {
    const index = new SearchIndex<string>();
    const messages = [shown("a", "Istanbul"), shown("b", "Strasse")];
    const fold = (lang: string) => (text: string) => foldForSearch(text, lang);
    index.sync("1:a", ["en"], messages, fold("en"));
    index.start();
    await drain();
    expect(index.complete()).toBe(true);
    expect(index.textOf("a", "Istanbul")).toBe("istanbul");
    // Same array, another language: every text is to make again.
    index.sync("1:a", ["tr"], messages, fold("tr"));
    expect(index.complete()).toBe(false);
    index.start();
    await drain();
    expect(index.complete()).toBe(true);
    expect(index.textOf("a", "Istanbul")).toBe("ıstanbul");
    index.stop();
  });
  it("a new owner with the same messages makes the index incomplete", async () => {
    const index = new SearchIndex<string>();
    const messages = [shown("a", "one")];
    index.sync("1:a", [], messages, (text) => text);
    index.start();
    await drain();
    expect(index.complete()).toBe(true);
    index.sync("2:a", [], messages, (text) => text);
    expect(index.complete()).toBe(false);
    index.stop();
  });

  it("the chat's language changing", async () => {
    const messages = conversation(twelve);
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
    const view = render(<WaypointChat client={client} locale="en" />);
    await waitFor(
      () => expect(document.querySelectorAll(".wp-markdown")).toHaveLength(12),
      { timeout: 30_000 },
    );
    await act(async () => {
      screen.getByRole("button", { name: english["chat.outline"] }).click();
    });
    await type("apples");
    expect(status()).toBe("11 messages match");
    const chinese = createFormatter("zh-Hans");
    const seen: string[] = [];
    const observer = new MutationObserver(() => seen.push(status()));
    observer.observe(document.querySelector("nav[data-outline]")!, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    view.rerender(<WaypointChat client={client} locale="zh-Hans" />);
    await waitFor(() =>
      expect(status()).toBe(chinese("chat.outlineMatches", { count: 11 })),
    );
    observer.disconnect();
    expect(links()).toHaveLength(11);
    expect(seen).not.toContain(chinese("chat.outlineMatches", { count: 0 }));
    client.dispose();
  });

  it.each(["", 0, 1])(
    "reuses inline image policies with cacheKey %j and refreshes changed decisions",
    async (cacheKey) => {
      const image = "https://images.example.test/photo.png";
      const messages = conversation([`![orchard](${image})`, "apples"]);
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
      const host = (
        allowed: boolean,
        key?: string | number,
        origin?: string,
        withAllow = true,
      ) => (
        <WaypointChat
          client={client}
          markdownImages={{
            ...(withAllow
              ? { allow: (url: string) => allowed && url === image }
              : {}),
            cacheKey: key,
            origin,
          }}
        />
      );
      const view = render(host(false, cacheKey));
      await waitFor(() =>
        expect(document.querySelectorAll(".wp-markdown")).toHaveLength(2),
      );
      await act(async () => {
        screen.getByRole("button", { name: english["chat.outline"] }).click();
      });
      await type("orchard");
      expect(links()).toEqual(["m1"]);
      const before = projected.count;
      view.rerender(host(false, cacheKey));
      expect(status()).toBe("1 message matches");
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(projected.count).toBe(before);
      expect(links()).toEqual(["m1"]);

      view.rerender(host(false, cacheKey, new URL(image).origin));
      await waitFor(() => expect(links()).toEqual([]));
      view.rerender(host(false, cacheKey));
      await waitFor(() => expect(links()).toEqual(["m1"]));

      view.rerender(host(true, "allowed"));
      await waitFor(() =>
        expect(status()).toBe(
          createFormatter("en")("chat.outlineMatches", { count: 0 }),
        ),
      );
      expect(links()).toEqual([]);
      expect(document.querySelector(".wp-markdown img")).not.toBeNull();
      expect(document.querySelector("[data-outline-link]")).toBeNull();

      view.rerender(host(false));
      await waitFor(() => expect(links()).toEqual(["m1"]));
      view.rerender(host(true));
      await waitFor(() => expect(links()).toEqual([]));

      view.rerender(host(true, cacheKey));
      await waitFor(() => expect(links()).toEqual([]));
      view.rerender(host(false, cacheKey, undefined, false));
      await waitFor(() => expect(links()).toEqual(["m1"]));
      expect(
        document.querySelector("[data-outline-link]")?.textContent,
      ).toContain("orchard");
      expect(document.querySelector(".wp-markdown img")).toBeNull();
      view.rerender(host(true, cacheKey));
      await waitFor(() => expect(links()).toEqual([]));
      expect(document.querySelector(".wp-markdown img")).not.toBeNull();
      client.dispose();
    },
  );

  it("a replacement client searches its own projection of shared message objects", async () => {
    const messages = conversation(["A shared message"]);
    const base = config();
    const make = () =>
      createWaypointClient({
        ...base,
        conversationId: "a",
        transport: {
          ...base.transport,
          read: async (id) => ({ protocol: "1.0", id, title: id, messages }),
        },
      });
    const first = make();
    const second = make();
    try {
      await Promise.all([first.ready, second.ready]);
      const shared = first.getSnapshot().conversation!.messages;
      const next = second.getSnapshot();
      vi.spyOn(second, "getSnapshot").mockReturnValue({
        ...next,
        conversation: { ...next.conversation!, messages: shared },
      });
      expect(first.getSnapshot().conversation!.messages[0]).toBe(shared[0]);
      expect(second.getSnapshot().conversation!.messages[0]).toBe(shared[0]);
      let keyword = "orchard";
      const Plain = () => <p>{keyword}</p>;
      const renderers = { markdown: Plain };
      const messageExcerpt = () => keyword;
      const host = (client: typeof first) => (
        <WaypointChat
          client={client}
          renderers={renderers}
          messageExcerpt={messageExcerpt}
        />
      );
      const view = render(host(first));
      await act(async () => {
        screen.getByRole("button", { name: english["chat.outline"] }).click();
        await vi.dynamicImportSettled();
      });
      await type("orchard");
      expect(status()).toBe("1 message matches");
      expect(links()).toEqual(["m1"]);

      keyword = "harbor";
      view.rerender(host(second));
      await act(async () => {
        screen.getByRole("button", { name: english["chat.outline"] }).click();
        await vi.dynamicImportSettled();
      });
      await type("orchard");
      expect(status()).toBe("No messages match");
      expect(links()).toEqual([]);
      await type("harbor");
      expect(status()).toBe("1 message matches");
      expect(links()).toEqual(["m1"]);
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it("a host's excerpt function made anew on each render", async () => {
    const messages = conversation(twelve);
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
    // A replaced renderer: only the host's excerpt names a message's text.
    const Plain = ({ text }: { text: string }) => <p data-plain="">{text}</p>;
    const renderers = { markdown: Plain };
    const host = () => (
      <WaypointChat
        client={client}
        renderers={renderers}
        messageExcerpt={(message) => message.content}
      />
    );
    const view = render(host());
    await waitFor(
      () => expect(document.querySelectorAll("[data-plain]")).toHaveLength(12),
      { timeout: 30_000 },
    );
    await act(async () => {
      screen.getByRole("button", { name: english["chat.outline"] }).click();
    });
    await type("apples");
    expect(status()).toBe("11 messages match");
    view.rerender(host());
    expect(status()).toBe("11 messages match");
    view.rerender(host());
    expect(status()).toBe("11 messages match");
    expect(links()).toHaveLength(11);
    client.dispose();
  });
});
