// @vitest-environment jsdom
// While the stock Markdown chunk loads, a message never shows its source:
// comments and reference definitions it hides stay hidden, and the outline
// has no excerpt until the safe parser is ready. After the chunk failed, a
// message shows its stored text as written until it renders.
import { readFileSync } from "node:fs";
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
import { english } from "../../src/react/i18n";
import type {
  Conversation,
  ConversationPage,
  Message,
} from "../../src/protocol/generated";
import type { WaypointChatProps } from "../../src/react/index";
import type { WaypointClient } from "../../src/core/client";
import { config } from "../support/client";
import { outlineIds, outlineStatus } from "../support/outline-dom";
import { waitForOutline } from "../support/outline";

// The chunk's availability, controlled per test.
const chunk = {
  hold: undefined as Promise<void> | undefined,
  fail: 0,
  broken: false,
};
const MARKDOWN = "../../src/react/markdown";

const clients = new Set<WaypointClient>();
afterEach(() => {
  cleanup();
  for (const client of clients) client.dispose();
  clients.clear();
});
// The chunk loads once per module instance: each test starts without it.
beforeEach(async () => {
  // An earlier import must not consume the next case's mock failure.
  await vi.dynamicImportSettled();
  // A test that failed while holding or failing the chunk leaves no state.
  Object.assign(chunk, { hold: undefined, fail: 0, broken: false });
  vi.resetModules();
  vi.doMock(MARKDOWN, async (importActual) => {
    await chunk.hold;
    if (chunk.fail > 0) {
      chunk.fail--;
      throw new Error("chunk failed to load");
    }
    const actual =
      await importActual<typeof import("../../src/react/markdown")>();
    // Checked at render time, so a test can mend the renderer mid-way.
    const Actual = actual.default;
    return {
      ...actual,
      default: (props: Parameters<typeof Actual>[0]) => {
        if (chunk.broken) throw new Error("renderer failed");
        return <Actual {...props} />;
      },
    };
  });
});
const marked = [
  "<!-- HIDDEN-COMMENT -->",
  "Visible text",
  "",
  "[ref]: https://example.com/HIDDEN-DEFINITION",
].join("\n");
// A failed `marked` body as `bodies()` reads it: the text as written,
// whitespace collapsed.
const asWritten = marked.replace(/\s+/g, " ").trim();
const reply = (content: string, id = "m-1"): Message =>
  ({
    id,
    role: "assistant",
    content,
    blocks: [],
    createdAt: 1,
    status: "completed",
  }) as Message;
async function chat(
  messages: Message[],
  props: Partial<WaypointChatProps> = {},
) {
  const { WaypointChat } = await import("../../src/react/index");
  const { createWaypointClient } = await import("../../src/core/client");
  const base = config();
  let shown = messages;
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      read: async (id) =>
        ({ protocol: "1.0", id, title: id, messages: shown }) as Conversation,
    },
  });
  clients.add(client);
  await client.ready;
  render(<WaypointChat client={client} {...props} />);
  return {
    client,
    set: async (next: Message[]) => {
      shown = next;
      await act(async () => {
        await client.refresh();
      });
    },
  };
}
const toggle = () =>
  screen.getByRole("button", { name: english["chat.outline"] });
const outlineText = () =>
  document.getElementById(toggle().getAttribute("aria-controls")!)
    ?.textContent ?? "";
// What the messages' bodies show, without the sender each bubble names
// and the actions under it.
const bodies = () =>
  [...document.querySelectorAll("article")]
    .map((article) => {
      const body = article.cloneNode(true) as HTMLElement;
      body
        .querySelectorAll('[data-sender], [data-part="messageActions"]')
        .forEach((sender) => sender.remove());
      return body.textContent;
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
const liveRegions = () =>
  [...document.querySelectorAll('[role="status"], [aria-live]')]
    .map((element) => element.textContent)
    .join(" ");

describe("the stock renderer while its chunk is not there", () => {
  it("while loading: a loading label, never the source; plain outline labels; then the message and excerpts", async () => {
    let release!: () => void;
    chunk.hold = new Promise<void>((resolve) => (release = resolve));
    await chat([reply(marked)]);
    await waitFor(() =>
      expect(screen.getByText(english["chat.messageLoading"])).toBeTruthy(),
    );
    fireEvent.click(toggle());
    await waitForOutline();
    expect(document.body.textContent).not.toMatch(/HIDDEN/);
    expect(outlineText()).toBe("Assistant, message 1");
    expect(liveRegions()).not.toMatch(/HIDDEN/);
    await act(async () => {
      release();
      await chunk.hold;
    });
    await waitFor(() => expect(bodies()).toBe("Visible text"));
    await waitFor(() =>
      expect(outlineText()).toBe("Assistant, message 1: Visible text"),
    );
    expect(document.body.textContent).not.toMatch(/HIDDEN/);
    chunk.hold = undefined;
  });
  // One alert for the transcript with one Retry. Failed bodies show their
  // stored text; a whitespace-only body with no blocks or files draws no
  // bubble.
  const unavailable = () =>
    [...document.querySelectorAll('[role="alert"]')].filter((alert) =>
      alert.textContent?.includes(english["chat.messagesUnavailable"]),
    );
  const retry = () =>
    within(unavailable()[0] as HTMLElement).getByRole("button", {
      name: english["chat.retry"],
    });
  const openAndFilter = async (value: string) => {
    fireEvent.click(toggle());
    await waitForOutline();
    fireEvent.change(
      screen.getByRole("searchbox", { name: english["chat.outlineFilter"] }),
      { target: { value } },
    );
  };
  it("while loading, the filter already matches messages not loaded yet", async () => {
    let release!: () => void;
    chunk.hold = new Promise<void>((resolve) => (release = resolve));
    const { WaypointChat } = await import("../../src/react/index");
    const { createWaypointClient } = await import("../../src/core/client");
    const entry = (id: string, text: string) => ({
      id,
      role: "assistant" as const,
      text,
      revision: "1",
    });
    const readPage = vi.fn(async (id: string): Promise<ConversationPage> => ({
      conversation: {
        protocol: "1.0",
        id,
        title: id,
        messages: [
          reply("Loaded **shipping** reply", "loaded"),
          reply("Newest reply", "tail"),
        ],
      },
      snapshotId: "snapshot",
      outline: [
        entry("old", "Earlier shipping question"),
        entry("other", "Something else"),
        entry("loaded", "Loaded shipping reply"),
        // After the message that waits, so making the texts goes past it.
        entry("later", "Later shipping note"),
        entry("tail", "Newest reply"),
      ],
      olderCursor: "older",
      heldClientMessageIds: [],
    }));
    const base = config();
    const client = createWaypointClient({
      ...base,
      transport: { ...base.transport, readPage },
    });
    clients.add(client);
    await client.ready;
    render(<WaypointChat client={client} />);
    await waitFor(() =>
      expect(screen.getAllByText(english["chat.messageLoading"])).toHaveLength(
        2,
      ),
    );
    await openAndFilter("shipping");
    await waitFor(() => expect(outlineIds()).toEqual(["old", "later"]));
    // The loaded messages' texts still wait for the renderer.
    expect(outlineStatus()).toBe(english["chat.outlineSearching"]);
    await act(async () => {
      release();
      await chunk.hold;
    });
    chunk.hold = undefined;
    await waitFor(() => expect(outlineStatus()).toBe("3 messages match"));
    expect(outlineIds()).toEqual(["old", "loaded", "later"]);
    expect(readPage).toHaveBeenCalledOnce();
  });
  it("while loading, the filter already matches a host's own text", async () => {
    let release!: () => void;
    chunk.hold = new Promise<void>((resolve) => (release = resolve));
    // A replaced bubble hides what a message shows, so only the host's text
    // is searched, and that needs no renderer.
    await chat([reply(marked), reply("Something else", "m-2")], {
      slots: { bubble: () => <span>Redacted</span> },
      messageExcerpt: (message) =>
        message.id === "m-1" ? "Host summary" : "Other note",
    });
    await waitFor(() =>
      expect(document.querySelector("article[data-message-id]")).toBeTruthy(),
    );
    await openAndFilter("host summary");
    await waitFor(() => expect(outlineStatus()).toBe("1 message matches"));
    expect(outlineIds()).toEqual(["m-1"]);
    // Let the held load finish: still pending, it would take the next
    // test's failure.
    await act(async () => {
      release();
      await import(MARKDOWN);
    });
    chunk.hold = undefined;
  });
  it("after the chunk failed to load, the filter lists the matches and says how many", async () => {
    chunk.fail = 1;
    await chat([
      reply(marked),
      reply("Also failed", "m-2"),
      reply("Failed too", "m-3"),
    ]);
    await waitFor(() => expect(unavailable()).toHaveLength(1));
    await openAndFilter("failed");
    await waitFor(() => expect(outlineStatus()).toBe("2 messages match"));
    expect(outlineIds()).toEqual(["m-2", "m-3"]);
    expect(chunk.fail).toBe(0);
    // The load is still failed: nothing asked for the chunk again.
    expect(unavailable()).toHaveLength(1);
  });
  it("while a Retry loads, the filter searches the stored text the bodies show", async () => {
    chunk.fail = 1;
    await chat([reply(marked), reply("Also failed", "m-2")]);
    await waitFor(() => expect(unavailable()).toHaveLength(1));
    let release!: () => void;
    chunk.hold = new Promise<void>((resolve) => (release = resolve));
    await act(async () => {
      fireEvent.click(retry());
    });
    // Opened only now, so no text was made while the load had failed.
    await openAndFilter("hidden-comment");
    await waitFor(() => expect(outlineStatus()).toBe("1 message matches"));
    expect(outlineIds()).toEqual(["m-1"]);
    await act(async () => {
      release();
      await chunk.hold;
    });
    chunk.hold = undefined;
    // Rendered, the comment is not shown, so it no longer matches.
    await waitFor(() => expect(outlineStatus()).toBe("No messages match"));
    expect(outlineIds()).toEqual([]);
  });
  it("an empty body draws the empty markdown wrapper while the chunk loads and after it failed, and reports no failure", async () => {
    let release!: () => void;
    chunk.hold = new Promise<void>((resolve) => (release = resolve));
    chunk.fail = 1;
    await chat([reply("")]);
    const wrapper = () => document.querySelector("article .wp-markdown");
    await waitFor(() =>
      expect(document.querySelector("article[data-message-id]")).toBeTruthy(),
    );
    expect(document.body.textContent).not.toContain(
      english["chat.messageLoading"],
    );
    expect(wrapper()).toBeTruthy();
    expect(wrapper()!.childNodes).toHaveLength(0);
    await act(async () => {
      release();
      await chunk.hold;
    });
    chunk.hold = undefined;
    // The load has failed: the wrapper stays, with nothing to report.
    await act(async () => {});
    expect(chunk.fail).toBe(0);
    expect(wrapper()).toBeTruthy();
    expect(wrapper()!.childNodes).toHaveLength(0);
    expect(unavailable()).toHaveLength(0);
    expect(document.body.textContent).not.toContain(
      english["chat.messageUnavailable"],
    );
  });
  it("failed messages keep their bubbles with their stored text; the rendered text replaces it", async () => {
    const style = document.createElement("style");
    style.textContent = readFileSync("src/react/styles.css", "utf8");
    document.head.append(style);
    try {
      chunk.fail = 1;
      const { set } = await chat([reply(marked), reply("Also failed", "m-2")]);
      await waitFor(() => expect(unavailable()).toHaveLength(1));
      const bubbles = () => [
        ...document.querySelectorAll<HTMLElement>(
          'article [data-part="bubble"]',
        ),
      ];
      expect(bubbles()).toHaveLength(2);
      for (const bubble of bubbles())
        expect(getComputedStyle(bubble).display).not.toBe("none");
      expect(
        [...document.querySelectorAll("[data-markdown-fallback]")].map(
          (shown) => shown.textContent,
        ),
      ).toEqual([marked, "Also failed"]);
      await set([
        reply(marked),
        reply("Also failed", "m-2"),
        reply("New", "m-3"),
      ]);
      // Until the chunk has loaded: a load still pending would take the
      // next test's failure.
      await waitFor(() => {
        expect(document.querySelector("[data-markdown-fallback]")).toBeNull();
        expect(bodies()).toBe("Visible text Also failed New");
      });
      expect(unavailable()).toHaveLength(0);
      for (const bubble of bubbles())
        expect(getComputedStyle(bubble).display).not.toBe("none");
    } finally {
      style.remove();
    }
  });
  it("a failed chunk: one alert with Retry, the stored text in the bodies; a new body tries again", async () => {
    chunk.fail = 1;
    const { set } = await chat([reply(marked), reply("Also failed", "m-2")]);
    await waitFor(() => expect(unavailable()).toHaveLength(1));
    expect(bodies()).toBe(`${asWritten} Also failed`);
    expect(document.body.textContent).toMatch(/HIDDEN-COMMENT/);
    expect(document.body.textContent).toMatch(/HIDDEN-DEFINITION/);
    await set([
      reply(marked),
      reply("Also failed", "m-2"),
      reply("Second reply", "m-3"),
    ]);
    await waitFor(() => {
      expect(document.querySelector("[data-markdown-fallback]")).toBeNull();
      expect(bodies()).toBe("Visible text Also failed Second reply");
    });
    expect(unavailable()).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/HIDDEN/);
  });
  it("a failed message body whose text changes asks for the chunk again", async () => {
    chunk.fail = 1;
    const { set } = await chat([reply(marked)]);
    await waitFor(() => expect(unavailable()).toHaveLength(1));
    await set([reply(marked + "\n\nMore")]);
    await waitFor(() => {
      expect(document.querySelector("[data-markdown-fallback]")).toBeNull();
      expect(bodies()).toBe("Visible text More");
    });
    expect(unavailable()).toHaveLength(0);
  });
  it("Retry asks for the chunk again; a repeated failure keeps the alert; the next Retry recovers", async () => {
    chunk.fail = 2;
    await chat([reply(marked), reply("Also failed", "m-2")]);
    await waitFor(() => expect(unavailable()).toHaveLength(1));
    await act(async () => {
      fireEvent.click(retry());
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await waitFor(() => expect(retry().getAttribute("aria-busy")).toBeNull());
    expect(unavailable()).toHaveLength(1);
    expect(bodies()).toBe(`${asWritten} Also failed`);
    await act(async () => {
      fireEvent.click(retry());
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await waitFor(() => {
      expect(document.querySelector("[data-markdown-fallback]")).toBeNull();
      expect(bodies()).toBe("Visible text Also failed");
    });
    expect(unavailable()).toHaveLength(0);
    fireEvent.click(toggle());
    await waitForOutline();
    expect(outlineText()).not.toMatch(/HIDDEN/);
    expect(liveRegions()).not.toMatch(/HIDDEN/);
  });
  it("the messages removed while a Retry is held: no alert and no stale body", async () => {
    chunk.fail = 1;
    const { set } = await chat([reply(marked)]);
    await waitFor(() => expect(unavailable()).toHaveLength(1));
    let release!: () => void;
    chunk.hold = new Promise<void>((resolve) => (release = resolve));
    await act(async () => {
      fireEvent.click(retry());
    });
    await set([]);
    await act(async () => {
      release();
      await chunk.hold;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    chunk.hold = undefined;
    // The notice waits for the code, whose import takes its own time.
    await waitFor(() => expect(unavailable()).toHaveLength(0));
    expect(bodies()).toBe("");
    expect(document.body.textContent).not.toMatch(/HIDDEN/);
  });
  it("a renderer that throws: the one alert, the stored text in the body", async () => {
    chunk.broken = true;
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await chat([reply(marked)]);
      await waitFor(() => expect(unavailable()).toHaveLength(1));
      expect(bodies()).toBe(asWritten);
      expect(document.body.textContent).toMatch(/HIDDEN-COMMENT/);
      expect(document.body.textContent).toMatch(/HIDDEN-DEFINITION/);
    } finally {
      chunk.broken = false;
      quiet.mockRestore();
    }
  });
  it("after a renderer threw, Retry renders the bodies again", async () => {
    chunk.broken = true;
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await chat([reply(marked), reply("Also failed", "m-2")]);
      await waitFor(() => expect(unavailable()).toHaveLength(1));
      chunk.broken = false;
      await act(async () => {
        fireEvent.click(retry());
      });
      await waitFor(() => expect(bodies()).toBe("Visible text Also failed"));
      // The chunk is ready: Retry only renders again, so nothing is pending.
      expect(document.querySelector("[data-markdown-fallback]")).toBeNull();
      expect(unavailable()).toHaveLength(0);
      expect(document.body.textContent).not.toMatch(/HIDDEN/);
    } finally {
      chunk.broken = false;
      quiet.mockRestore();
    }
  });
  describe("the stored text in place of a body that cannot be rendered", () => {
    const fallbacks = () => [
      ...document.querySelectorAll<HTMLElement>("[data-markdown-fallback]"),
    ];
    const articles = () => [
      ...document.querySelectorAll<HTMLElement>("article[data-message-id]"),
    ];
    const bubbles = () => [
      ...document.querySelectorAll<HTMLElement>('article [data-part="bubble"]'),
    ];
    const loadingShown = () =>
      document.body.textContent?.includes(english["chat.messageLoading"]);
    let style: HTMLStyleElement | undefined;
    const styled = () => {
      style = document.createElement("style");
      style.textContent = readFileSync("src/react/styles.css", "utf8");
      document.head.append(style);
    };
    afterEach(() => {
      style?.remove();
      style = undefined;
    });
    // Holds the next load of the chunk until the returned release is called.
    const hold = () => {
      let release!: () => void;
      chunk.hold = new Promise<void>((resolve) => (release = resolve));
      return release;
    };
    const finish = async (release: () => void) => {
      await act(async () => {
        release();
        await chunk.hold;
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      chunk.hold = undefined;
    };
    // A test that leaves the chunk failed ends by loading it, so the next
    // test starts from a fresh load of its own.
    const recover = async () => {
      chunk.fail = 0;
      await act(async () => {
        fireEvent.click(retry());
      });
      // A whitespace-only body shows the loading line until the load ends.
      await waitFor(() => {
        expect(unavailable()).toHaveLength(0);
        expect(fallbacks()).toHaveLength(0);
        expect(loadingShown()).toBe(false);
      });
    };
    const markdownBlock = {
      id: "b-1",
      type: "markdown",
      body: { text: "Block text" },
    };
    it("a failed chunk shows each message's stored text as written, escaped, in a drawn bubble beside the one alert", async () => {
      styled();
      chunk.fail = 1;
      await chat([
        reply("Plain **bold** <b>tag</b>"),
        reply("Also failed", "m-2"),
      ]);
      await waitFor(() => expect(unavailable()).toHaveLength(1));
      expect(
        articles().map((article) =>
          [...article.querySelectorAll("[data-markdown-fallback]")].map(
            (shown) => shown.textContent,
          ),
        ),
      ).toEqual([["Plain **bold** <b>tag</b>"], ["Also failed"]]);
      expect(document.querySelector("article :is(b, strong)")).toBeNull();
      for (const paragraph of document.querySelectorAll(
        "[data-markdown-fallback] p",
      ))
        expect(getComputedStyle(paragraph).whiteSpace).toBe("pre-wrap");
      expect(document.querySelector("[data-body-unavailable]")).toBeNull();
      for (const bubble of bubbles())
        expect(getComputedStyle(bubble).display).not.toBe("none");
      expect(
        within(unavailable()[0] as HTMLElement).getAllByRole("button"),
      ).toHaveLength(1);
      for (const article of articles())
        expect(
          within(article).queryByRole("button", {
            name: english["chat.retry"],
          }),
        ).toBeNull();
      await recover();
    });
    it("while a Retry loads, the stored text stays; once it loads, the rendered Markdown replaces it, the text once", async () => {
      chunk.fail = 1;
      await chat([reply(marked), reply("Also failed", "m-2")]);
      await waitFor(() => expect(unavailable()).toHaveLength(1));
      const first = fallbacks()[0];
      const release = hold();
      await act(async () => {
        fireEvent.click(retry());
      });
      expect(loadingShown()).toBe(false);
      // The same node: the text is not replaced while the Retry loads.
      expect(fallbacks()[0]).toBe(first);
      expect(fallbacks().map((shown) => shown.textContent)).toEqual([
        marked,
        "Also failed",
      ]);
      await act(async () => {
        release();
        await chunk.hold;
      });
      chunk.hold = undefined;
      // The real module is still being imported right after the release.
      await waitFor(() => {
        expect(fallbacks()).toHaveLength(0);
        expect(bodies()).toBe("Visible text Also failed");
        expect(document.body.textContent).not.toMatch(/HIDDEN/);
        expect(unavailable()).toHaveLength(0);
      });
    });
    it("a Retry that fails again keeps the stored text and the one alert", async () => {
      chunk.fail = 2;
      await chat([reply(marked), reply("Also failed", "m-2")]);
      await waitFor(() => expect(unavailable()).toHaveLength(1));
      await act(async () => {
        fireEvent.click(retry());
      });
      await waitFor(() => {
        // Both failures used: the Retry did ask for the chunk.
        expect(chunk.fail).toBe(0);
        expect(retry().getAttribute("aria-busy")).toBeNull();
        expect(unavailable()).toHaveLength(1);
        expect(bodies()).toBe(`${asWritten} Also failed`);
      });
      expect(
        within(unavailable()[0] as HTMLElement).getAllByRole("button"),
      ).toHaveLength(1);
      await recover();
    });
    it("a body whose text changes while the chunk keeps failing shows the new text once", async () => {
      chunk.fail = 2;
      const { set } = await chat([reply(marked)]);
      await waitFor(() => expect(unavailable()).toHaveLength(1));
      await set([reply(marked + "\n\nMore")]);
      await waitFor(() => {
        expect(chunk.fail).toBe(0);
        expect(unavailable()).toHaveLength(1);
        expect(fallbacks().map((shown) => shown.textContent)).toEqual([
          marked + "\n\nMore",
        ]);
      });
      await recover();
    });
    it("a stock markdown block whose chunk failed shows its text in its frame", async () => {
      chunk.fail = 1;
      await chat([
        { ...reply(""), blocks: [markdownBlock] } as unknown as Message,
      ]);
      await waitFor(() => expect(unavailable()).toHaveLength(1));
      expect(
        [
          ...document.querySelectorAll(
            '[data-part="widgetFrame"] [data-markdown-fallback]',
          ),
        ].map((shown) => shown.textContent),
      ).toEqual(["Block text"]);
      await recover();
    });
    it("a whitespace-only body still hides its bubble, with the one alert", async () => {
      styled();
      chunk.fail = 1;
      await chat([reply("   \n "), reply("\t", "m-2")]);
      await waitFor(() => expect(unavailable()).toHaveLength(1));
      expect(fallbacks()).toHaveLength(0);
      expect(articles()).toHaveLength(2);
      for (const article of articles())
        expect(article.hasAttribute("data-body-unavailable")).toBe(true);
      for (const bubble of bubbles())
        expect(getComputedStyle(bubble).display).toBe("none");
      await recover();
    });
    it("a whitespace-only body while a Retry loads shows the loading line, not an empty bubble", async () => {
      styled();
      chunk.fail = 1;
      await chat([reply("   \n ")]);
      await waitFor(() => expect(unavailable()).toHaveLength(1));
      const release = hold();
      await act(async () => {
        fireEvent.click(retry());
      });
      expect(articles()[0]!.textContent).toContain(
        english["chat.messageLoading"],
      );
      expect(fallbacks()).toHaveLength(0);
      await finish(release);
      await waitFor(() => {
        expect(unavailable()).toHaveLength(0);
        expect(loadingShown()).toBe(false);
      });
    });
    it("a host Markdown renderer is untouched by a failed chunk", async () => {
      chunk.fail = 1;
      await chat([reply("x")], {
        renderers: {
          markdown: ({ text }: { text: string }) => <span>Host {text}</span>,
        },
      });
      await waitFor(() => expect(chunk.fail).toBe(0));
      await act(async () => {});
      expect(screen.getAllByText("Host x")).toHaveLength(1);
      expect(fallbacks()).toHaveLength(0);
      expect(unavailable()).toHaveLength(0);
    });
    it("a host-registered markdown widget wins over the stored text", async () => {
      chunk.fail = 1;
      await chat(
        [{ ...reply(""), blocks: [markdownBlock] } as unknown as Message],
        { widgets: [{ type: "markdown", render: () => <p>Host widget</p> }] },
      );
      await waitFor(() => expect(chunk.fail).toBe(0));
      await act(async () => {});
      expect(screen.getAllByText("Host widget")).toHaveLength(1);
      expect(fallbacks()).toHaveLength(0);
      expect(unavailable()).toHaveLength(0);
    });
    it("the stored text is not announced, after the failure, while a Retry loads or after it", async () => {
      chunk.fail = 1;
      await chat([reply(marked)]);
      await waitFor(() => expect(unavailable()).toHaveLength(1));
      const quiet = () => {
        expect(liveRegions()).not.toContain("Visible text");
        expect(liveRegions()).not.toMatch(/HIDDEN/);
      };
      quiet();
      const release = hold();
      await act(async () => {
        fireEvent.click(retry());
      });
      quiet();
      await finish(release);
      await waitFor(() => expect(bodies()).toBe("Visible text"));
      quiet();
    });
    it("a failed whitespace-only body with files keeps its bubble", async () => {
      styled();
      chunk.fail = 1;
      await chat([
        {
          ...reply("  "),
          attachments: [
            {
              id: "f-1",
              name: "a.txt",
              mediaType: "text/plain",
              size: 3,
              url: "https://example.com/a.txt",
            },
          ],
        } as Message,
      ]);
      await waitFor(() => expect(unavailable()).toHaveLength(1));
      expect(document.querySelector("[data-body-unavailable]")).toBeNull();
      for (const bubble of bubbles())
        expect(getComputedStyle(bubble).display).not.toBe("none");
      expect(screen.getByText("a.txt")).toBeTruthy();
      await recover();
    });
  });
});
