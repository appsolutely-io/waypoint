// @vitest-environment jsdom
// A reply streaming in says so: visibly in its bubble, as busy to assistive
// technology, and once in the polite reply row.
import { it, expect, afterEach } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  WaypointChat,
  type PartProps,
  type Slots,
} from "../../src/react/index";
import { english } from "../../src/react/i18n";
import { createWaypointClient } from "../../src/core/client";
import type { Message } from "../../src/protocol/generated";
import { config, createManualClock } from "../support/client";
afterEach(cleanup);

async function chat(
  last: Partial<Message>,
  replyStatus?: "failed" | "unavailable",
  slots?: Slots,
  clock?: ReturnType<typeof createManualClock>,
) {
  const base = config();
  const client = createWaypointClient({
    ...base,
    ...(clock && { platform: { ...base.platform, clock: clock.clock } }),
    transport: {
      ...base.transport,
      read: async () => ({
        protocol: "1.0",
        id: "conversation-a",
        title: "Chat",
        messages: [
          { id: "u", role: "user", content: "Hi", blocks: [], createdAt: 0 },
          {
            id: "a",
            role: "assistant",
            content: "Working through the list",
            blocks: [],
            createdAt: 1,
            ...last,
          } as Message,
        ],
        ...(replyStatus && { replyStatus }),
      }),
    },
  });
  await client.ready;
  render(<WaypointChat client={client} slots={slots} />);
  await waitFor(() =>
    expect(document.querySelector('[data-message-id="a"]')).not.toBeNull(),
  );
  return client;
}

it("a reply being written is busy, marked in its bubble and said in the reply row", async () => {
  const client = await chat({ status: "writing" });
  const article = document.querySelector('[data-message-id="a"]')!;
  expect(article.getAttribute("aria-busy")).toBe("true");
  const marker = article.querySelector("[data-writing]")!;
  expect(marker.textContent).toBe(english["reply.writing"]);
  const row = document.querySelector('[data-part="replyRow"] [role="status"]')!;
  await waitFor(() => expect(row.textContent).toBe(english["reply.writing"]));
  // Seen once, in the bubble: the row says it to assistive technology only.
  expect(row.querySelector("p")!.classList.contains("wp-sr-only")).toBe(true);
  client.dispose();
});

it("a finished reply is not busy and carries no marker", async () => {
  const client = await chat({ status: "completed" });
  const article = document.querySelector('[data-message-id="a"]')!;
  expect(article.hasAttribute("aria-busy")).toBe(false);
  expect(article.querySelector("[data-writing]")).toBeNull();
  client.dispose();
});

it.each(["failed", "unavailable"] as const)(
  "a reply still marked writing that the host reports %s is not busy, and the row says so",
  async (replyStatus) => {
    const client = await chat({ status: "writing" }, replyStatus);
    const article = document.querySelector('[data-message-id="a"]')!;
    expect(article.hasAttribute("aria-busy")).toBe(false);
    expect(article.querySelector("[data-writing]")).toBeNull();
    const row = document.querySelector(
      '[data-part="replyRow"] [role="status"]',
    )!;
    await waitFor(() =>
      expect(row.textContent).toBe(english[`reply.${replyStatus}`]),
    );
    client.dispose();
  },
);

it("a writingIndicator slot replaces the writing marker alone; the package's markdown stays", async () => {
  const client = await chat({ status: "writing" }, undefined, {
    writingIndicator: () => <span data-host-indicator="">Thinking</span>,
  });
  const article = document.querySelector('[data-message-id="a"]')!;
  expect(article.querySelector("[data-writing]")).toBeNull();
  expect(article.querySelector("[data-host-indicator]")!.textContent).toBe(
    "Thinking",
  );
  // The package's markdown, from its own chunk; a reply still being
  // written holds back its unfinished last word.
  await waitFor(() =>
    expect(article.querySelector(".wp-markdown")?.textContent).toBe(
      "Working through the",
    ),
  );
  expect(article.getAttribute("aria-busy")).toBe("true");
  client.dispose();
});

it("a writingIndicator slot that returns null removes the marker; the reply row still says Writing to assistive technology", async () => {
  const client = await chat({ status: "writing" }, undefined, {
    writingIndicator: () => null,
  });
  const article = document.querySelector('[data-message-id="a"]')!;
  expect(article.querySelector("[data-writing]")).toBeNull();
  expect(
    article.querySelector('[data-part="writingIndicator"]')!.childNodes.length,
  ).toBe(0);
  const row = document.querySelector('[data-part="replyRow"] [role="status"]')!;
  await waitFor(() => expect(row.textContent).toBe(english["reply.writing"]));
  client.dispose();
});

it("the writingIndicator slot is given phase writing and overdue false while the reply is written, then overdue true once the row is overdue, in the same element", async () => {
  const clock = createManualClock(1000);
  const given: PartProps<"writingIndicator">["data"][] = [];
  const client = await chat(
    { status: "writing" },
    undefined,
    {
      writingIndicator: (props) => {
        given.push(props.data);
        return <span data-host-indicator="">{props.children}</span>;
      },
    },
    clock,
  );
  const element = document.querySelector("[data-host-indicator]");
  expect(given.at(-1)).toEqual({ phase: "writing", overdue: false });
  expect(Object.keys(given.at(-1)!).sort()).toEqual(["overdue", "phase"]);
  await act(async () => {
    await clock.advance(15000);
  });
  expect(client.getSnapshot().replyState).toBe("overdue");
  expect(given.at(-1)).toEqual({ phase: "writing", overdue: true });
  expect(document.querySelector("[data-host-indicator]")).toBe(element);
  client.dispose();
});

it("the writingIndicator Part is not drawn for a finished reply", async () => {
  const client = await chat({ status: "completed" }, undefined, {
    writingIndicator: () => <span data-host-indicator="" />,
  });
  expect(document.querySelector('[data-part="writingIndicator"]')).toBeNull();
  client.dispose();
});
