// @vitest-environment jsdom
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
import type { ReactElement } from "react";
import { WaypointChat, type PartProps } from "../../src/react/ui";
import {
  createWaypointClient,
  type MessageVersionPort,
} from "../../src/core/client";
import type { Message } from "../../src/protocol/generated";
import { MessageVersionActions } from "../../docs/examples/message-versions";
import { config } from "../support/client";
import { harness } from "../support/reply-version";
import { problemEnglish } from "../../src/react/problem-messages";
afterEach(cleanup);

const messages: Message[] = [
  { id: "u1", role: "user", content: "Hello", blocks: [], createdAt: 1 },
  {
    id: "a1",
    role: "assistant",
    content: "Hi",
    blocks: [],
    createdAt: 2,
    status: "completed",
    versionIndex: 1,
    versionCount: 2,
  },
];
async function chat(
  parts: Record<string, (props: PartProps) => ReactElement>,
  versions?: MessageVersionPort,
) {
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: structuredClone(messages),
      }),
    },
    versions,
  });
  await client.ready;
  render(<WaypointChat client={client} parts={parts} />);
  await screen.findByText("Hi", {}, { timeout: 5000 });
  return client;
}

describe("message versions are the host's controls", () => {
  it("the messageActions part receives each message's data", async () => {
    const seen: unknown[] = [];
    const client = await chat({
      messageActions: (props) => {
        seen.push(props.data);
        return <span>actions</span>;
      },
    });
    expect(seen).toContainEqual({
      message: {
        id: "a1",
        role: "assistant",
        status: "completed",
        versionIndex: 1,
        versionCount: 2,
      },
    });
    client.dispose();
  });

  it("the documented example regenerates once, steps within bounds, and edits only sent user messages", async () => {
    const versions: MessageVersionPort = {
      edit: vi.fn(async () => {}),
      regenerate: vi.fn(async () => {}),
      select: vi.fn(async () => {}),
    };
    const client = await chat(
      { messageActions: (props) => <MessageVersionActions {...props} /> },
      versions,
    );
    const assistant = screen.getByText("Hi").closest("article") as HTMLElement;
    const regenerate = within(assistant).getByRole("button", {
      name: "Regenerate",
    });
    await act(async () => {
      fireEvent.click(regenerate);
      fireEvent.click(regenerate);
    });
    await waitFor(() => expect(versions.regenerate).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(versions.regenerate).toHaveBeenCalledTimes(1);
    expect(
      within(assistant)
        .getByRole("button", { name: "Previous version" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await act(async () => {
      fireEvent.click(
        within(assistant).getByRole("button", { name: "Next version" }),
      );
    });
    await waitFor(() => expect(versions.select).toHaveBeenCalled());
    expect(versions.select).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: "a1", index: 2 }),
    );
    expect(
      within(assistant).queryByRole("button", { name: "Edit" }),
    ).toBeNull();
    const user = screen.getByText("Hello").closest("article") as HTMLElement;
    expect(within(user).getByRole("button", { name: "Edit" })).toBeDefined();
    expect(
      within(user).queryByRole("button", { name: "Regenerate" }),
    ).toBeNull();
    client.dispose();
  });

  it("the documented editor keeps a failed edit and replays the same request", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const edit = vi
      .fn()
      .mockRejectedValueOnce(new Error("Response lost"))
      .mockResolvedValue(undefined);
    const client = await chat(
      { messageActions: (props) => <MessageVersionActions {...props} /> },
      { edit, regenerate: async () => {}, select: async () => {} },
    );
    try {
      const own = within(screen.getByText("Hello").closest("article")!);
      fireEvent.click(own.getByRole("button", { name: "Edit" }));
      const status = own.getByRole("status");
      expect(status.textContent).toBe("");
      fireEvent.change(own.getByRole("textbox", { name: "Edit message" }), {
        target: { value: "Recoverable example edit" },
      });
      await waitFor(() =>
        expect(
          own
            .getByRole("button", { name: "Send" })
            .getAttribute("aria-disabled"),
        ).toBe("false"),
      );
      fireEvent.click(own.getByRole("button", { name: "Send" }));
      await waitFor(() =>
        expect(own.getByRole("status").textContent).not.toBe(""),
      );
      expect(own.getByRole("textbox", { name: "Edit message" })).toHaveProperty(
        "value",
        "Recoverable example edit",
      );
      fireEvent.click(own.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(edit).toHaveBeenCalledTimes(2));
      expect(edit.mock.calls[1]![0].clientReplyId).toBe(
        edit.mock.calls[0]![0].clientReplyId,
      );
      await waitFor(() =>
        expect(own.queryByRole("textbox", { name: "Edit message" })).toBeNull(),
      );
    } finally {
      client.dispose();
      error.mockRestore();
    }
  });
  it.each([false, true])(
    "the example uses only a new edit problem (reported=%s)",
    async (reported) => {
      const client = await chat(
        { messageActions: (props) => <MessageVersionActions {...props} /> },
        {
          edit: async () => {},
          select: async () => {},
          regenerate: async () => {},
        },
      );
      try {
        act(() => client.report({ code: "rate-limited", id: "unrelated" }));
        const before = client.getSnapshot().problem;
        vi.spyOn(client, "editMessage").mockImplementation(async () => {
          if (reported) client.report({ code: "rate-limited", id: "edited" });
          return false;
        });
        const own = within(screen.getByText("Hello").closest("article")!);
        fireEvent.click(own.getByRole("button", { name: "Edit" }));
        await waitFor(() =>
          expect(
            own
              .getByRole("button", { name: "Send" })
              .getAttribute("aria-disabled"),
          ).toBe("false"),
        );
        fireEvent.click(own.getByRole("button", { name: "Send" }));
        await waitFor(() =>
          expect(own.getByRole("status").textContent).toBe(
            problemEnglish[
              reported ? "chat.problem.rateLimited" : "chat.problem.unavailable"
            ],
          ),
        );
        if (!reported) expect(client.getSnapshot().problem).toBe(before);
      } finally {
        client.dispose();
      }
    },
  );

  it("the example's actions are unavailable while a reply is written, and a queued send has none", async () => {
    const versions: MessageVersionPort = {
      edit: vi.fn(async () => {}),
      regenerate: vi.fn(async () => {}),
      select: vi.fn(async () => {}),
    };
    messages[1] = { ...messages[1]!, status: "writing" };
    try {
      const client = await chat(
        { messageActions: (props) => <MessageVersionActions {...props} /> },
        versions,
      );
      const assistant = screen
        .getByText("Hi")
        .closest("article") as HTMLElement;
      const regenerate = within(assistant).getByRole("button", {
        name: "Regenerate",
      });
      expect(regenerate.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(regenerate);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(versions.regenerate).not.toHaveBeenCalled();
      // A queued send is a pending row: it gets no version actions.
      await act(async () => {
        await client.setDraft("Queued text");
      });
      for (const pending of document.querySelectorAll('[data-role="pending"]'))
        expect(
          within(pending as HTMLElement).queryByRole("button", {
            name: "Edit",
          }),
        ).toBeNull();
      client.dispose();
    } finally {
      messages[1] = { ...messages[1]!, status: "completed" };
    }
  });
});

it("rendered default actions and host parts use the same selected historical reply", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  h.frame({ type: "text.delta", text: "Hidden live" });
  render(<WaypointChat client={h.client} />);
  await act(async () => {
    await h.client.selectVersion("a", 1);
  });
  const article = (await screen.findByText("History 1")).closest("article")!;
  expect(
    await within(article).findByRole("button", { name: "Copy" }),
  ).toBeDefined();
  expect(
    within(article).getByRole("button", { name: "Good response" }),
  ).toBeDefined();
  expect(
    within(article)
      .getByRole("button", { name: "Next version" })
      .getAttribute("aria-disabled"),
  ).not.toBe("true");
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  await act(async () => {
    h.frame({ type: "text.delta", text: "+" });
  });
  expect(screen.queryByText("Hidden live+")).toBeNull();
  const seen: unknown[] = [];
  cleanup();
  render(
    <WaypointChat
      client={h.client}
      parts={{
        messageActions: ({ data }) => {
          seen.push(data);
          return <span>Host actions</span>;
        },
      }}
    />,
  );
  expect(seen).toContainEqual({
    message: {
      id: "a",
      role: "assistant",
      status: "completed",
      versionIndex: 1,
      versionCount: 3,
    },
  });
});
