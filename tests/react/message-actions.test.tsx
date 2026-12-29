// @vitest-environment jsdom
// Each message has its actions without a host part: copy, regenerate,
// edit and resend, and feedback, each only where the client can do it.
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WaypointChat } from "../../src/react/ui";
import {
  createWaypointClient,
  type FeedbackInput,
  type MessageVersionPort,
  type WaypointClient,
} from "../../src/core/client";
import type { Message } from "../../src/protocol/generated";
import { config } from "../support/client";
import "../../src/react/markdown";
import "../../src/react/message-actions";
import { problemEnglish } from "../../src/react/problem-messages";
afterEach(cleanup);

const messages: Message[] = [
  { id: "u1", role: "user", content: "Hello there", blocks: [], createdAt: 1 },
  {
    id: "a1",
    role: "assistant",
    content: "Hi, how can I help?",
    blocks: [],
    createdAt: 2,
    status: "completed",
  },
];
async function chat(
  options: {
    versions?: MessageVersionPort;
    feedback?: (input: FeedbackInput) => Promise<void>;
    shown?: Message[];
    locale?: string;
    /** Runs before every read; a throw fails it. */
    reading?: () => void;
    form?: boolean;
    wrap?: (client: WaypointClient) => WaypointClient;
  } = {},
) {
  const base = config();
  const made = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      ...(options.form && {
        negotiate: async () => ({
          protocol: "1.1",
          capabilities: ["form-fill"],
        }),
      }),
      read: async (id) => {
        options.reading?.();
        return {
          ...(options.form && { mode: "form-fill" as const }),
          protocol: options.form ? "1.1" : "1.0",
          id,
          title: "Chat",
          messages: structuredClone(options.shown ?? messages),
        };
      },
    },
    versions: options.versions,
    ...(options.feedback && { feedback: { send: options.feedback } }),
  });
  const client = options.wrap?.(made) ?? made;
  await client.ready;
  render(<WaypointChat client={client} locale={options.locale} />);
  await screen.findByText("Hi, how can I help?", {}, { timeout: 5000 });
  return client;
}
const actionsOf = (id: string) =>
  document.querySelector<HTMLElement>(
    `[data-message-id="${id}"] [data-part="messageActions"]`,
  )!;

it("copies a message's text and says it was copied", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  const client = await chat();
  const actions = within(actionsOf("a1"));
  await userEvent.click(await actions.findByRole("button", { name: "Copy" }));
  expect(writeText).toHaveBeenCalledWith("Hi, how can I help?");
  expect(await actions.findByRole("status")).toHaveProperty(
    "textContent",
    "Copied",
  );
  expect(
    await within(actionsOf("u1")).findByRole("button", { name: "Copy" }),
  ).toBeTruthy();
  client.dispose();
});

it.each([
  ["refuses", { writeText: async () => Promise.reject(new Error("denied")) }],
  ["is missing", undefined],
])("says a copy failed when the clipboard %s", async (_name, clipboard) => {
  Object.defineProperty(navigator, "clipboard", {
    value: clipboard,
    configurable: true,
  });
  const client = await chat();
  const actions = within(actionsOf("a1"));
  await userEvent.click(await actions.findByRole("button", { name: "Copy" }));
  await waitFor(() =>
    expect(actions.getByRole("status").textContent).toBe("Could not copy"),
  );
  client.dispose();
});

it("regenerates a reply and edits and resends the user's message", async () => {
  const regenerate = vi.fn(async () => {});
  const edit = vi.fn(async () => {});
  const client = await chat({
    versions: { regenerate, edit, select: async () => {} },
  });
  const reply = within(actionsOf("a1"));
  await userEvent.click(
    await reply.findByRole("button", { name: "Regenerate" }),
  );
  await waitFor(() => expect(regenerate).toHaveBeenCalledTimes(1));
  expect(reply.queryByRole("button", { name: "Edit" })).toBeNull();
  const own = within(actionsOf("u1"));
  expect(own.queryByRole("button", { name: "Regenerate" })).toBeNull();
  await userEvent.click(await own.findByRole("button", { name: "Edit" }));
  const field = own.getByRole("textbox", { name: "Edit message" });
  expect(field).toHaveProperty("value", "Hello there");
  expect(document.activeElement).toBe(field);
  await userEvent.clear(field);
  await userEvent.type(field, "Hello again");
  await userEvent.click(own.getByRole("button", { name: "Send" }));
  await waitFor(() =>
    expect(edit).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: "u1", content: "Hello again" }),
    ),
  );
  await waitFor(() =>
    expect(own.queryByRole("textbox", { name: "Edit message" })).toBeNull(),
  );
  expect(document.activeElement).toBe(
    own.getByRole("button", { name: "Edit" }),
  );
  client.dispose();
});

it("keeps a failed edit and its reason, then replays its original request id", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const edit = vi
    .fn()
    .mockRejectedValueOnce({ code: "refused" })
    .mockResolvedValue(undefined);
  const client = await chat({
    versions: { edit, select: async () => {}, regenerate: async () => {} },
  });
  try {
    const own = within(actionsOf("u1"));
    fireEvent.click(own.getByRole("button", { name: "Edit" }));
    const status = own.getByRole("status");
    expect(status.textContent).toBe("");
    fireEvent.change(own.getByRole("textbox", { name: "Edit message" }), {
      target: { value: "Keep my edit" },
    });
    fireEvent.click(own.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        own.getByRole("button", { name: "Send" }).getAttribute("aria-disabled"),
      ).toBe("false"),
    );
    expect(own.getByRole("textbox", { name: "Edit message" })).toHaveProperty(
      "value",
      "Keep my edit",
    );
    expect(own.getByRole("status")).toBe(status);
    expect(status.textContent).toContain("refused");
    expect(
      screen
        .queryAllByRole("alert")
        .some((alert) => alert.textContent?.includes("refused")),
    ).toBe(false);
    fireEvent.click(own.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(2));
    expect(edit.mock.calls[1]![0].clientReplyId).toBe(
      edit.mock.calls[0]![0].clientReplyId,
    );
    await waitFor(() =>
      expect(own.queryByRole("textbox", { name: "Edit message" })).toBeNull(),
    );
    expect(client.getSnapshot().problem).toBeNull();
    expect(
      screen
        .queryAllByRole("alert")
        .some((alert) => alert.textContent?.includes("refused")),
    ).toBe(false);
  } finally {
    client.dispose();
    error.mockRestore();
  }
});
it("keeps an already announced edit problem suppressed through retry and Cancel", async () => {
  let rejectRetry!: (reason: unknown) => void;
  const edit = vi
    .fn()
    .mockRejectedValueOnce({ code: "refused" })
    .mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectRetry = reject;
        }),
    );
  const client = await chat({
    versions: { edit, select: async () => {}, regenerate: async () => {} },
  });
  try {
    const own = within(actionsOf("u1"));
    fireEvent.click(own.getByRole("button", { name: "Edit" }));
    fireEvent.click(own.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(own.getByRole("status").textContent).toContain("refused"),
    );
    const problem = client.getSnapshot().problem;
    fireEvent.click(own.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(2));
    expect(client.getSnapshot().problem).toBe(problem);
    expect(
      screen
        .queryAllByRole("alert")
        .some((alert) => alert.textContent?.includes("refused")),
    ).toBe(false);
    fireEvent.click(own.getByRole("button", { name: "Cancel" }));
    expect(own.queryByRole("textbox")).toBeNull();
    expect(client.getSnapshot().problem).toBe(problem);
    expect(
      screen
        .queryAllByRole("alert")
        .some((alert) => alert.textContent?.includes("refused")),
    ).toBe(false);
    cleanup();
    render(<WaypointChat client={client} />);
    expect(
      screen
        .queryAllByRole("alert")
        .some((alert) => alert.textContent?.includes("refused")),
    ).toBe(false);
    cleanup();
    act(() => {
      client.report({ code: "rate-limited", id: "unrelated" });
    });
    render(<WaypointChat client={client} />);
    expect(
      screen
        .queryAllByRole("alert")
        .some((alert) => alert.textContent?.includes("too many requests")),
    ).toBe(true);
  } finally {
    rejectRetry?.({ code: "refused" });
    await act(async () => {});
    client.dispose();
  }
});

it.each([false, true])(
  "uses only a new edit problem as its reason (reported=%s)",
  async (reported) => {
    const client = await chat({
      versions: {
        edit: async () => {},
        select: async () => {},
        regenerate: async () => {},
      },
    });
    try {
      act(() => client.report({ code: "rate-limited", id: "unrelated" }));
      const before = client.getSnapshot().problem;
      vi.spyOn(client, "editMessage").mockImplementation(async () => {
        if (reported) client.report({ code: "rate-limited", id: "edited" });
        return false;
      });
      const own = within(actionsOf("u1"));
      fireEvent.click(own.getByRole("button", { name: "Edit" }));
      fireEvent.click(own.getByRole("button", { name: "Send" }));
      await waitFor(() =>
        expect(own.getByRole("status").textContent).toBe(
          problemEnglish[
            reported ? "chat.problem.rateLimited" : "chat.problem.inDoubt"
          ],
        ),
      );
      if (reported) expect(client.getSnapshot().problem).not.toBe(before);
      else expect(client.getSnapshot().problem).toBe(before);
      expect(
        screen
          .queryAllByRole("alert")
          .some((alert) =>
            alert.textContent?.includes(
              problemEnglish["chat.problem.rateLimited"],
            ),
          ),
      ).toBe(!reported);
    } finally {
      client.dispose();
    }
  },
);

it("does not unsuppress an edit problem when its retry reports no new problem", async () => {
  const client = await chat({
    versions: {
      edit: async () => {
        throw { code: "refused" };
      },
      select: async () => {},
      regenerate: async () => {},
    },
  });
  try {
    const own = within(actionsOf("u1"));
    fireEvent.click(own.getByRole("button", { name: "Edit" }));
    fireEvent.click(own.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(own.getByRole("status").textContent).toBe(
        problemEnglish["chat.problem.refused"],
      ),
    );
    const problem = client.getSnapshot().problem;
    vi.spyOn(client, "editMessage").mockResolvedValue(false);
    fireEvent.click(own.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(own.getByRole("status").textContent).toBe(
        problemEnglish["chat.problem.inDoubt"],
      ),
    );
    expect(client.getSnapshot().problem).toBe(problem);
    expect(
      screen
        .queryAllByRole("alert")
        .some((alert) =>
          alert.textContent?.includes(problemEnglish["chat.problem.refused"]),
        ),
    ).toBe(false);
  } finally {
    client.dispose();
  }
});

it.each([false, true, undefined] as const)(
  "honors a custom client's edit result %s",
  async (result) => {
    const client = await chat({
      versions: {
        edit: async () => {},
        select: async () => {},
        regenerate: async () => {},
      },
    });
    vi.spyOn(client, "editMessage").mockResolvedValue(result);
    const own = within(actionsOf("u1"));
    fireEvent.click(own.getByRole("button", { name: "Edit" }));
    fireEvent.click(own.getByRole("button", { name: "Send" }));
    await act(async () => {});
    expect(own.queryByRole("textbox", { name: "Edit message" }) !== null).toBe(
      result === false,
    );
    client.dispose();
  },
);
it("retains text typed while an earlier edit is being accepted", async () => {
  let release!: () => void;
  const edit = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const client = await chat({
    versions: { edit, select: async () => {}, regenerate: async () => {} },
  });
  const own = within(actionsOf("u1"));
  fireEvent.click(own.getByRole("button", { name: "Edit" }));
  fireEvent.click(own.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
  fireEvent.change(own.getByRole("textbox", { name: "Edit message" }), {
    target: { value: "Newer edit" },
  });
  await act(async () => release());
  expect(own.getByRole("textbox", { name: "Edit message" })).toHaveProperty(
    "value",
    "Newer edit",
  );
  client.dispose();
});
it("drops retained edit text when the client is disposed", async () => {
  const client = await chat({
    versions: {
      edit: async () => {},
      select: async () => {},
      regenerate: async () => {},
    },
  });
  fireEvent.click(
    within(actionsOf("u1")).getByRole("button", { name: "Edit" }),
  );
  fireEvent.change(within(actionsOf("u1")).getByRole("textbox"), {
    target: { value: "Private edit" },
  });
  act(() => client.dispose());
  expect(within(actionsOf("u1")).queryByRole("textbox")).toBeNull();
});
it("does not close a reopened editor when a cancelled edit is accepted", async () => {
  const pending = heldAction();
  const edit = vi.fn(() => pending.promise);
  const client = await chat({
    versions: { edit, select: async () => {}, regenerate: async () => {} },
  });
  try {
    fireEvent.click(
      within(actionsOf("u1")).getByRole("button", { name: "Edit" }),
    );
    fireEvent.submit(actionsOf("u1").querySelector("form")!);
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
    fireEvent.click(
      within(actionsOf("u1")).getByRole("button", { name: "Cancel" }),
    );
    fireEvent.click(
      within(actionsOf("u1")).getByRole("button", { name: "Edit" }),
    );
    await act(async () => pending.resolve());
    expect(within(actionsOf("u1")).getByRole("textbox")).toHaveProperty(
      "value",
      "Hello there",
    );
  } finally {
    pending.resolve();
    client.dispose();
  }
});
it("restores open edits only in their conversation without taking focus", async () => {
  const client = await chat({
    versions: {
      edit: async () => {},
      select: async () => {},
      regenerate: async () => {},
    },
  });
  try {
    fireEvent.click(
      within(actionsOf("u1")).getByRole("button", { name: "Edit" }),
    );
    fireEvent.change(within(actionsOf("u1")).getByRole("textbox"), {
      target: { value: "A edit" },
    });
    await act(async () => {
      await client.switchConversation("B");
    });
    const b = within(actionsOf("u1"));
    expect(b.queryByRole("textbox")).toBeNull();
    fireEvent.click(b.getByRole("button", { name: "Edit" }));
    fireEvent.change(b.getByRole("textbox"), { target: { value: "B edit" } });
    await act(async () => {
      await client.switchConversation("conversation-a");
    });
    const a = within(actionsOf("u1")).getByRole("textbox");
    expect(a).toHaveProperty("value", "A edit");
    expect(document.activeElement).not.toBe(a);
    fireEvent.click(
      within(actionsOf("u1")).getByRole("button", { name: "Cancel" }),
    );
    await act(async () => {
      await client.switchConversation("B");
    });
    expect(within(actionsOf("u1")).getByRole("textbox")).toHaveProperty(
      "value",
      "B edit",
    );
    await act(async () => {
      await client.switchConversation("conversation-a");
    });
    expect(within(actionsOf("u1")).queryByRole("textbox")).toBeNull();
  } finally {
    client.dispose();
  }
});
it.each(["accepted-away", "failed-away", "newer-after-return"] as const)(
  "settles an edit after navigation: %s",
  async (stage) => {
    const pending = heldAction();
    const edit = vi.fn(() => pending.promise);
    const client = await chat({
      versions: { edit, select: async () => {}, regenerate: async () => {} },
    });
    try {
      fireEvent.click(
        within(actionsOf("u1")).getByRole("button", { name: "Edit" }),
      );
      fireEvent.change(within(actionsOf("u1")).getByRole("textbox"), {
        target: { value: "Submitted edit" },
      });
      fireEvent.submit(actionsOf("u1").querySelector("form")!);
      await waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
      await act(async () => {
        await client.switchConversation("B");
      });
      expect(within(actionsOf("u1")).queryByRole("textbox")).toBeNull();
      if (stage === "newer-after-return") {
        await act(async () => {
          await client.switchConversation("conversation-a");
        });
        fireEvent.change(within(actionsOf("u1")).getByRole("textbox"), {
          target: { value: "Newer edit" },
        });
      }
      await act(async () => {
        if (stage === "failed-away") pending.reject({ code: "unavailable" });
        else pending.resolve();
      });
      if (stage !== "newer-after-return")
        await act(async () => {
          await client.switchConversation("conversation-a");
        });
      const own = within(actionsOf("u1"));
      if (stage === "accepted-away")
        expect(own.queryByRole("textbox")).toBeNull();
      else
        expect(own.getByRole("textbox")).toHaveProperty(
          "value",
          stage === "failed-away" ? "Submitted edit" : "Newer edit",
        );
    } finally {
      pending.resolve();
      client.dispose();
    }
  },
);
it.each(["while away", "after the return"] as const)(
  "says an edit's outcome is unconfirmed when its request fails %s",
  async (stage) => {
    const pending = heldAction();
    const edit = vi.fn(() => pending.promise);
    const client = await chat({
      versions: { edit, select: async () => {}, regenerate: async () => {} },
    });
    const go = (id: string) =>
      act(async () => {
        await client.switchConversation(id);
      });
    try {
      fireEvent.click(
        within(actionsOf("u1")).getByRole("button", { name: "Edit" }),
      );
      fireEvent.change(within(actionsOf("u1")).getByRole("textbox"), {
        target: { value: "Submitted edit" },
      });
      fireEvent.submit(actionsOf("u1").querySelector("form")!);
      await waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
      await go("B");
      if (stage === "after the return") await go("conversation-a");
      await act(async () => {
        pending.reject({ code: "unavailable" });
      });
      if (stage === "while away") await go("conversation-a");
      const own = within(actionsOf("u1"));
      await waitFor(() =>
        expect(own.getByRole("status").textContent).toBe(
          problemEnglish["chat.problem.inDoubt"],
        ),
      );
      expect(own.getByRole("textbox")).toHaveProperty(
        "value",
        "Submitted edit",
      );
    } finally {
      pending.resolve();
      client.dispose();
    }
  },
);
it.each(["rating", "read"] as const)(
  "leaves a failed %s beside the composer when an edit from an earlier visit fails",
  async (other) => {
    const pending = heldAction();
    const edit = vi.fn(() => pending.promise);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let offline = false;
    const client = await chat({
      versions: { edit, select: async () => {}, regenerate: async () => {} },
      feedback: async () => {
        throw { code: "rate-limited" };
      },
      reading: () => {
        if (offline) throw { code: "unavailable" };
      },
    });
    try {
      fireEvent.click(
        within(actionsOf("u1")).getByRole("button", { name: "Edit" }),
      );
      fireEvent.change(within(actionsOf("u1")).getByRole("textbox"), {
        target: { value: "Submitted edit" },
      });
      fireEvent.submit(actionsOf("u1").querySelector("form")!);
      await waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
      for (const id of ["B", "conversation-a"])
        await act(async () => {
          await client.switchConversation(id);
        });
      if (other === "rating")
        fireEvent.click(
          within(actionsOf("a1")).getByRole("button", {
            name: "Good response",
          }),
        );
      else {
        offline = true;
        await act(async () => {
          await client.refresh();
        });
      }
      const notice = () =>
        screen
          .queryAllByRole("alert")
          .find((alert) => within(alert).queryByRole("button"));
      await waitFor(() => expect(notice()).toBeDefined());
      const problem = client.getSnapshot().problem;
      const shown = notice()!.textContent;
      await act(async () => {
        pending.reject({ code: "refused" });
      });
      const own = within(actionsOf("u1"));
      await waitFor(() =>
        expect(own.getByRole("status").textContent).toBe(
          problemEnglish["chat.problem.inDoubt"],
        ),
      );
      expect(own.getByRole("textbox")).toHaveProperty(
        "value",
        "Submitted edit",
      );
      expect(client.getSnapshot().problem).toBe(problem);
      expect(notice()?.textContent).toBe(shown);
    } finally {
      pending.resolve();
      client.dispose();
      error.mockRestore();
    }
  },
);
it.each(["open", "cancelled"] as const)(
  "shows a joined edit refusal like a same-visit refusal with the editor %s",
  async (editor) => {
    const refusal = problemEnglish["chat.problem.refused"];
    const rating = problemEnglish["chat.problem.rateLimited"];
    const own = () => within(actionsOf("u1"));
    const submit = () => {
      fireEvent.click(own().getByRole("button", { name: "Edit" }));
      fireEvent.change(own().getByRole("textbox"), {
        target: { value: "Submitted edit" },
      });
      fireEvent.submit(actionsOf("u1").querySelector("form")!);
    };
    const cancel = () => {
      fireEvent.click(own().getByRole("button", { name: "Cancel" }));
      expect(own().queryByRole("textbox")).toBeNull();
    };
    const notice = () =>
      screen
        .getAllByRole("alert")
        .find((alert) => alert.hasAttribute("data-announcement"));

    for (const joined of [false, true]) {
      const pending = heldAction();
      const edit = vi.fn(() => pending.promise);
      const diagnostic = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const client = await chat({
        versions: { edit, select: async () => {}, regenerate: async () => {} },
        feedback: async () => {
          throw { code: "rate-limited" };
        },
      });
      try {
        submit();
        await waitFor(() => expect(edit).toHaveBeenCalledOnce());
        if (joined) {
          for (const id of ["B", "conversation-a"])
            await act(async () => {
              await client.switchConversation(id);
            });
          cancel();
          submit();
          await act(async () => {});
        }
        fireEvent.click(
          within(actionsOf("a1")).getByRole("button", {
            name: "Good response",
          }),
        );
        await waitFor(() => expect(notice()?.textContent).toContain(rating));
        const announcement = client.getSnapshot().announcement;
        if (editor === "cancelled") cancel();
        await act(async () => pending.reject({ code: "refused" }));

        if (editor === "open") {
          expect(own().getByRole("status").textContent).toBe(refusal);
          expect(own().getByRole("textbox")).toHaveProperty(
            "value",
            "Submitted edit",
          );
          expect(notice()?.textContent).toBe("");
        } else {
          expect(own().queryByRole("textbox")).toBeNull();
          expect(notice()?.textContent).toContain(refusal);
        }
        expect(client.getSnapshot().problem?.code).toBe("refused");
        expect(notice()?.getAttribute("data-announcement")).toBe(
          String(announcement + 1),
        );
        expect(edit).toHaveBeenCalledOnce();
      } finally {
        pending.resolve();
        client.dispose();
        cleanup();
        diagnostic.mockRestore();
      }
    }
  },
);
it.each([
  ["u1", "u2"],
  ["u2", "u1"],
])(
  "shows each of two edits that fail together its own reason (%s first)",
  async (...order) => {
    const pending = { u1: heldAction(), u2: heldAction() };
    const edit = vi.fn(
      (input: { messageId: string }) =>
        pending[input.messageId as "u1" | "u2"].promise,
    );
    const client = await chat({
      shown: [...messages, { ...messages[0]!, id: "u2", createdAt: 3 }],
      versions: { edit, select: async () => {}, regenerate: async () => {} },
    });
    const codes = { u1: "refused", u2: "rate-limited" };
    try {
      for (const id of ["u1", "u2"]) {
        fireEvent.click(
          within(actionsOf(id)).getByRole("button", { name: "Edit" }),
        );
        fireEvent.submit(actionsOf(id).querySelector("form")!);
      }
      await waitFor(() => expect(edit).toHaveBeenCalledTimes(2));
      await act(async () => {
        for (const id of order as ("u1" | "u2")[])
          pending[id].reject({ code: codes[id] });
      });
      const reason = (id: string) =>
        within(actionsOf(id)).getByRole("status").textContent;
      await waitFor(() => expect(reason("u2")).not.toBe(""));
      expect([reason("u1"), reason("u2")]).toEqual([
        problemEnglish["chat.problem.refused"],
        problemEnglish["chat.problem.rateLimited"],
      ]);
      // The last one reported stands beside its editor only.
      expect(
        screen.queryAllByRole("alert").map((alert) => alert.textContent),
      ).toEqual([""]);
    } finally {
      pending.u1.resolve();
      pending.u2.resolve();
      client.dispose();
    }
  },
);
it.each([
  ["accepted", "first"],
  ["accepted", "last"],
  ["cancelled", "first"],
  ["cancelled", "last"],
] as const)(
  "shows a failed edit its own reason when another edit is %s and settles %s",
  async (other, when) => {
    const pending = { u1: heldAction(), u2: heldAction() };
    const edit = vi.fn(
      (input: { messageId: string }) =>
        pending[input.messageId as "u1" | "u2"].promise,
    );
    const client = await chat({
      shown: [...messages, { ...messages[0]!, id: "u2", createdAt: 3 }],
      versions: { edit, select: async () => {}, regenerate: async () => {} },
    });
    const settle = {
      u1: () =>
        other === "accepted"
          ? pending.u1.resolve()
          : pending.u1.reject({ code: "refused" }),
      u2: () => pending.u2.reject({ code: "rate-limited" }),
    };
    try {
      for (const id of ["u1", "u2"]) {
        fireEvent.click(
          within(actionsOf(id)).getByRole("button", { name: "Edit" }),
        );
        fireEvent.submit(actionsOf(id).querySelector("form")!);
      }
      await waitFor(() => expect(edit).toHaveBeenCalledTimes(2));
      if (other === "cancelled")
        fireEvent.click(
          within(actionsOf("u1")).getByRole("button", { name: "Cancel" }),
        );
      await act(async () => {
        for (const id of when === "first"
          ? (["u1", "u2"] as const)
          : (["u2", "u1"] as const))
          settle[id]();
      });
      await waitFor(() =>
        expect(within(actionsOf("u2")).getByRole("status").textContent).toBe(
          problemEnglish["chat.problem.rateLimited"],
        ),
      );
      expect(within(actionsOf("u1")).queryByRole("textbox")).toBeNull();
      // Only the reason with no open editor is left for the composer.
      expect(
        screen
          .queryAllByRole("alert")
          .map((alert) => alert.textContent)
          .join(""),
      ).toBe(
        other === "cancelled" && when === "last"
          ? problemEnglish["chat.problem.refused"]
          : "",
      );
    } finally {
      pending.u1.resolve();
      pending.u2.resolve();
      client.dispose();
    }
  },
);
it("shows the refusal of an edit when the host replaced the client's method", async () => {
  const edit = vi.fn(async () => {
    throw { code: "refused" };
  });
  const client = await chat({
    versions: { edit, select: async () => {}, regenerate: async () => {} },
  });
  const original = client.editMessage;
  client.editMessage = async (id, content) => await original(id, content);
  try {
    const own = within(actionsOf("u1"));
    fireEvent.click(own.getByRole("button", { name: "Edit" }));
    fireEvent.click(own.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(own.getByRole("status").textContent).not.toBe(""),
    );
    expect(own.getByRole("status").textContent).toBe(
      problemEnglish["chat.problem.refused"],
    );
    expect(
      screen.queryAllByRole("alert").map((alert) => alert.textContent),
    ).toEqual([""]);
  } finally {
    client.dispose();
  }
});
it("shows a failed load of the edit action beside its editor and sends on the next try", async () => {
  const edit = vi.fn(async () => {});
  const client = await chat({
    versions: { edit, select: async () => {}, regenerate: async () => {} },
  });
  vi.doMock("../../src/core/on-demand", () => {
    throw new Error("Synthetic load failure");
  });
  try {
    const own = within(actionsOf("u1"));
    fireEvent.click(own.getByRole("button", { name: "Edit" }));
    fireEvent.click(own.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(own.getByRole("status").textContent).not.toBe(""),
    );
    expect(own.getByRole("status").textContent).toBe(
      problemEnglish["chat.problem.retryable"],
    );
    expect(client.getSnapshot().problem?.id).toBe("on-demand-load");
    expect(
      screen.queryAllByRole("alert").map((alert) => alert.textContent),
    ).toEqual([""]);
    expect(edit).not.toHaveBeenCalled();
    vi.doUnmock("../../src/core/on-demand");
    fireEvent.click(own.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(edit).toHaveBeenCalledOnce());
    await waitFor(() => expect(own.queryByRole("textbox")).toBeNull());
  } finally {
    vi.doUnmock("../../src/core/on-demand");
    client.dispose();
  }
});
it.each(["library", "custom"] as const)(
  "does not give a %s client's edit the problem of another conversation",
  async (kind) => {
    const pending = heldAction();
    const edit = vi.fn(() => pending.promise);
    const client = await chat({
      versions: { edit, select: async () => {}, regenerate: async () => {} },
      // The library knows nothing of a promise a custom client makes.
      ...(kind === "custom" && {
        wrap: (made) =>
          Object.assign(Object.create(made) as WaypointClient, {
            editMessage: async (id: string, content: string) =>
              made.editMessage(id, content),
          }),
      }),
    });
    try {
      fireEvent.click(
        within(actionsOf("u1")).getByRole("button", { name: "Edit" }),
      );
      fireEvent.submit(actionsOf("u1").querySelector("form")!);
      await waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
      await act(async () => {
        await client.switchConversation("B");
      });
      act(() => client.report({ code: "rate-limited", id: "elsewhere" }));
      const problem = client.getSnapshot().problem;
      const notices = () =>
        screen
          .queryAllByRole("alert")
          .filter((alert) =>
            alert.textContent?.includes(
              problemEnglish["chat.problem.rateLimited"],
            ),
          );
      await waitFor(() => expect(notices()).toHaveLength(1));
      await act(async () => {
        pending.reject({ code: "refused" });
      });
      expect(client.getSnapshot().problem).toBe(problem);
      expect(notices()).toHaveLength(1);
      await act(async () => {
        await client.switchConversation("conversation-a");
      });
      await waitFor(() =>
        expect(within(actionsOf("u1")).getByRole("status").textContent).toBe(
          problemEnglish["chat.problem.inDoubt"],
        ),
      );
    } finally {
      pending.resolve();
      client.dispose();
    }
  },
);
it("shows the refusal of an edit in a form-fill conversation and keeps its text", async () => {
  const edit = vi.fn(async () => {});
  const client = await chat({
    versions: { edit, select: async () => {}, regenerate: async () => {} },
    form: true,
  });
  try {
    const own = within(actionsOf("u1"));
    fireEvent.click(own.getByRole("button", { name: "Edit" }));
    fireEvent.change(own.getByRole("textbox"), {
      target: { value: "Edited in a form" },
    });
    fireEvent.click(own.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(own.getByRole("status").textContent).toBe(
        problemEnglish["chat.problem.refused"],
      ),
    );
    expect(own.getByRole("textbox")).toHaveProperty(
      "value",
      "Edited in a form",
    );
    expect(edit).not.toHaveBeenCalled();
  } finally {
    client.dispose();
  }
});
it("cancelling an edit keeps the message and returns focus to Edit", async () => {
  const edit = vi.fn(async () => {});
  const client = await chat({
    versions: { regenerate: async () => {}, edit, select: async () => {} },
  });
  const editMessage = vi.spyOn(client, "editMessage");
  const own = within(actionsOf("u1"));
  await userEvent.click(await own.findByRole("button", { name: "Edit" }));
  await userEvent.clear(own.getByRole("textbox", { name: "Edit message" }));
  await userEvent.type(
    own.getByRole("textbox", { name: "Edit message" }),
    "Discard this edit",
  );
  await userEvent.click(own.getByRole("button", { name: "Cancel" }));
  expect(editMessage).not.toHaveBeenCalled();
  expect(edit).not.toHaveBeenCalled();
  expect(screen.getByText("Hello there").textContent).toBe("Hello there");
  expect(screen.queryByText("Discard this edit")).toBeNull();
  expect(document.activeElement).toBe(
    own.getByRole("button", { name: "Edit" }),
  );
  client.dispose();
});

it("rates a reply through the feedback port and shows the choice", async () => {
  const sent: FeedbackInput[] = [];
  const client = await chat({
    feedback: async (input) => void sent.push(input),
  });
  const reply = within(actionsOf("a1"));
  const good = await reply.findByRole("button", { name: "Good response" });
  expect(good.getAttribute("aria-pressed")).toBe("false");
  await userEvent.click(good);
  await waitFor(() => expect(good.getAttribute("aria-pressed")).toBe("true"));
  expect(sent.map((input) => input.rating)).toEqual(["positive"]);
  expect(
    within(actionsOf("u1")).queryByRole("button", { name: "Good response" }),
  ).toBeNull();
  client.dispose();
});

it("keeps each numbered version's own rating", async () => {
  const shown = structuredClone(messages);
  shown[1] = { ...shown[1]!, versionIndex: 1, versionCount: 2 };
  const client = await chat({
    shown,
    feedback: async () => {},
    versions: {
      edit: async () => {},
      regenerate: async () => {},
      select: async ({ index }) => {
        shown[1] = { ...shown[1]!, versionIndex: index };
      },
    },
  });
  try {
    const own = within(actionsOf("a1"));
    await userEvent.click(own.getByRole("button", { name: "Good response" }));
    await waitFor(() =>
      expect(
        own
          .getByRole("button", { name: "Good response" })
          .getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    await act(async () => {
      await client.selectVersion("a1", 2);
    });
    expect(
      own
        .getByRole("button", { name: "Good response" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
    await userEvent.click(own.getByRole("button", { name: "Bad response" }));
    await act(async () => {
      await client.selectVersion("a1", 1);
    });
    expect(
      own
        .getByRole("button", { name: "Good response" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      own
        .getByRole("button", { name: "Bad response" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  } finally {
    client.dispose();
  }
});
it("drops an unnumbered rating when content changes, even if the old content returns", async () => {
  const shown = structuredClone(messages);
  const client = await chat({ shown, feedback: async () => {} });
  try {
    const own = within(actionsOf("a1"));
    await userEvent.click(own.getByRole("button", { name: "Good response" }));
    await waitFor(() =>
      expect(
        own
          .getByRole("button", { name: "Good response" })
          .getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    for (const content of ["Different answer", "Hi"]) {
      shown[1] = { ...shown[1]!, content };
      await act(async () => {
        await client.refresh();
      });
      expect(
        own
          .getByRole("button", { name: "Good response" })
          .getAttribute("aria-pressed"),
      ).toBe("false");
    }
  } finally {
    client.dispose();
  }
});
it("offers only Copy without ports, and nothing while a reply is written", async () => {
  const client = await chat({
    shown: [
      ...messages,
      { id: "u2", role: "user", content: "More", blocks: [], createdAt: 3 },
      {
        id: "a2",
        role: "assistant",
        content: "Writing",
        blocks: [],
        createdAt: 4,
        status: "writing",
      },
    ],
  });
  const reply = within(actionsOf("a1"));
  await reply.findByRole("button", { name: "Copy" });
  expect(reply.queryByRole("button", { name: "Regenerate" })).toBeNull();
  expect(reply.queryByRole("button", { name: "Good response" })).toBeNull();
  expect(actionsOf("a2").querySelector("button")).toBeNull();
  client.dispose();
});

it("names the actions in Simplified Chinese", async () => {
  const client = await chat({
    locale: "zh-CN",
    versions: {
      regenerate: async () => {},
      edit: async () => {},
      select: async () => {},
    },
    feedback: async () => {},
  });
  const reply = within(actionsOf("a1"));
  for (const name of ["复制", "重新生成", "回答有帮助", "回答没有帮助"])
    expect(await reply.findByRole("button", { name })).toBeTruthy();
  expect(
    await within(actionsOf("u1")).findByRole("button", { name: "编辑" }),
  ).toBeTruthy();
  client.dispose();
});

it("a host part replaces the default actions", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      read: async (id) => ({ protocol: "1.0", id, title: "Chat", messages }),
    },
  });
  await client.ready;
  render(
    <WaypointChat
      client={client}
      parts={{ messageActions: () => <span>Host actions</span> }}
    />,
  );
  await screen.findByText("Hi, how can I help?", {}, { timeout: 5000 });
  expect(within(actionsOf("a1")).getByText("Host actions")).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(
    within(actionsOf("a1")).queryByRole("button", { name: "Copy" }),
  ).toBeNull();
  client.dispose();
});

it("walks a reply's versions in place as ‹ 2/3 ›", async () => {
  const select = vi.fn(async () => {});
  const client = await chat({
    versions: { regenerate: async () => {}, edit: async () => {}, select },
    shown: [
      messages[0]!,
      { ...messages[1]!, versionIndex: 2, versionCount: 3 },
    ],
  });
  const reply = within(actionsOf("a1"));
  const previous = await reply.findByRole("button", {
    name: "Previous version",
  });
  expect(previous.textContent).toBe("‹");
  expect(reply.getByText("2/3")).toBeTruthy();
  expect(reply.getByText("Version 2 of 3")).toBeTruthy();
  await userEvent.click(reply.getByRole("button", { name: "Next version" }));
  await waitFor(() =>
    expect(select).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: "a1", index: 3 }),
    ),
  );
  client.dispose();
});

it("keeps the walk's ends focusable but inert", async () => {
  const select = vi.fn(async () => {});
  const client = await chat({
    versions: { regenerate: async () => {}, edit: async () => {}, select },
    shown: [
      messages[0]!,
      { ...messages[1]!, versionIndex: 1, versionCount: 2 },
    ],
  });
  const reply = within(actionsOf("a1"));
  const previous = await reply.findByRole("button", {
    name: "Previous version",
  });
  expect(previous.getAttribute("aria-disabled")).toBe("true");
  await userEvent.click(previous);
  expect(select).not.toHaveBeenCalled();
  expect(reply.queryByText("1/1")).toBeNull();
  client.dispose();
});

it("shows no walk for a single version", async () => {
  const client = await chat({
    versions: {
      regenerate: async () => {},
      edit: async () => {},
      select: async () => {},
    },
  });
  const reply = within(actionsOf("a1"));
  await reply.findByRole("button", { name: "Regenerate" });
  expect(reply.queryByRole("button", { name: "Previous version" })).toBeNull();
  client.dispose();
});

it("shows no walk for a version outside its count", async () => {
  const client = await chat({
    versions: {
      regenerate: async () => {},
      edit: async () => {},
      select: async () => {},
    },
    shown: [
      messages[0]!,
      { ...messages[1]!, versionIndex: 4, versionCount: 3 },
    ],
  });
  const reply = within(actionsOf("a1"));
  await reply.findByRole("button", { name: "Regenerate" });
  expect(reply.queryByRole("button", { name: "Previous version" })).toBeNull();
  expect(reply.queryByRole("button", { name: "Next version" })).toBeNull();
  client.dispose();
});

for (const status of ["failed", "unavailable"] as const)
  it(`a reply ended as ${status} offers no copy, regenerate or feedback`, async () => {
    const ended: Message = {
      id: "a2",
      role: "assistant",
      content: "I started reading the orders, and then ",
      blocks: [],
      createdAt: 4,
      status,
    };
    const client = await chat({
      shown: [
        ...messages,
        { id: "u2", role: "user", content: "More", blocks: [], createdAt: 3 },
        ended,
      ],
      versions: {
        regenerate: async () => {},
        edit: async () => {},
        select: async () => {},
      },
      feedback: async () => {},
    });
    // The finished reply keeps its actions.
    await within(actionsOf("a1")).findByRole("button", {
      name: "Good response",
    });
    // Its Retry is in the reply row; there is nothing to copy or rate.
    expect(actionsOf("a2").querySelector("button")).toBeNull();
    expect(actionsOf("a2").querySelector('[role="group"]')).toBeNull();
    client.dispose();
  });

it("a failed reply with versions keeps the walk between them", async () => {
  const client = await chat({
    shown: [
      messages[0]!,
      { ...messages[1]!, status: "failed", versionIndex: 1, versionCount: 2 },
    ],
    versions: {
      regenerate: async () => {},
      edit: async () => {},
      select: async () => {},
    },
    feedback: async () => {},
  });
  const reply = within(actionsOf("a1"));
  await reply.findByRole("button", { name: "Next version" });
  expect(reply.queryByRole("button", { name: "Copy" })).toBeNull();
  expect(reply.queryByRole("button", { name: "Regenerate" })).toBeNull();
  expect(reply.queryByRole("button", { name: "Good response" })).toBeNull();
  client.dispose();
});

function heldAction() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

type ActionKind = "edit" | "select" | "regenerate" | "feedback";
async function actionClient(label: string) {
  const base = config();
  const pending: Record<ActionKind, ReturnType<typeof heldAction>[]> = {
    edit: [],
    select: [],
    regenerate: [],
    feedback: [],
  };
  const hold = (kind: ActionKind) => {
    const next = heldAction();
    pending[kind].push(next);
    return next.promise;
  };
  const edit = vi.fn(() => hold("edit"));
  const select = vi.fn(() => hold("select"));
  const regenerate = vi.fn(() => hold("regenerate"));
  const feedback = vi.fn(() => hold("feedback"));
  const client = createWaypointClient({
    ...base,
    accountId: label,
    versions: { edit, select, regenerate },
    feedback: { send: feedback },
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: messages.map((message) => ({
          ...message,
          content: `${label} ${message.role}`,
          ...(message.role === "assistant" && {
            versionIndex: 2,
            versionCount: 3,
          }),
        })),
      }),
    },
  });
  await client.ready;
  return { client, edit, select, regenerate, feedback, pending };
}

type VisitChange = "client" | "atomic" | "unmount";
const visitChanges: VisitChange[] = ["client", "unmount"];
async function actionVisit() {
  const first = await actionClient("First");
  const second = await actionClient("Second");
  const underlying = first.client;
  let snapshot: ReturnType<typeof underlying.getSnapshot> | undefined;
  const listeners = new Set<() => void>();
  first.client = {
    ...underlying,
    getSnapshot: () => snapshot ?? underlying.getSnapshot(),
    regenerate: (id) =>
      snapshot ? first.regenerate() : underlying.regenerate(id),
    subscribe: (listener) => {
      listeners.add(listener);
      const stop = underlying.subscribe(listener);
      return () => {
        listeners.delete(listener);
        stop();
      };
    },
  };
  const view = render(<WaypointChat client={first.client} />);
  await within(actionsOf("a1")).findByRole("button", { name: "Regenerate" });
  let current = first;
  const replace = async (change: VisitChange) => {
    if (change === "client") {
      current = second;
      view.rerender(<WaypointChat client={second.client} />);
    } else if (change === "atomic") {
      act(() => {
        const shown = first.client.getSnapshot();
        snapshot = {
          ...shown,
          pendingRestoration: {
            ...shown.pendingRestoration,
            ids: shown.pendingRestoration?.ids ?? [],
            visit: (shown.pendingRestoration?.visit ?? 0) + 1,
          },
        };
        for (const notify of listeners) notify();
      });
    } else if (change === "unmount") {
      view.unmount();
      current = second;
      render(<WaypointChat client={second.client} />);
    }
    await within(actionsOf("a1")).findByRole("button", { name: "Regenerate" });
  };
  const close = () => {
    first.client.dispose();
    second.client.dispose();
  };
  return { first, second, replace, current: () => current, close };
}

it.each(visitChanges)(
  "retires an edited draft after a %s change",
  async (change) => {
    const h = await actionVisit();
    try {
      fireEvent.click(
        await within(actionsOf("u1")).findByRole("button", { name: "Edit" }),
      );
      fireEvent.change(within(actionsOf("u1")).getByRole("textbox"), {
        target: { value: "Text from an earlier visit" },
      });
      await h.replace(change);
      expect(within(actionsOf("u1")).queryByRole("textbox")).toBeNull();
      fireEvent.click(
        within(actionsOf("u1")).getByRole("button", { name: "Edit" }),
      );
      expect(within(actionsOf("u1")).getByRole("textbox")).toHaveProperty(
        "value",
        `${h.current() === h.first ? "First" : "Second"} user`,
      );
      fireEvent.change(within(actionsOf("u1")).getByRole("textbox"), {
        target: { value: "Current edit" },
      });
      fireEvent.submit(actionsOf("u1").querySelector("form")!);
      await waitFor(() =>
        expect(h.current().edit).toHaveBeenCalledWith(
          expect.objectContaining({ content: "Current edit" }),
        ),
      );
      expect(h.first.edit).not.toHaveBeenCalledWith(
        expect.objectContaining({ content: "Text from an earlier visit" }),
      );
      await act(async () => h.current().pending.edit[0]!.resolve());
    } finally {
      h.close();
    }
  },
);

for (const change of visitChanges)
  it.each(["success", "failure"] as const)(
    `ignores a late copy %s after ${change} while a new copy waits`,
    async (outcome) => {
      const old = heldAction(),
        next = heldAction();
      const writeText = vi
        .fn()
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(next.promise);
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
      });
      const h = await actionVisit();
      try {
        fireEvent.click(
          within(actionsOf("a1")).getByRole("button", { name: "Copy" }),
        );
        expect(writeText).toHaveBeenNthCalledWith(1, "First assistant");
        await h.replace(change);
        fireEvent.click(
          within(actionsOf("a1")).getByRole("button", { name: "Copy" }),
        );
        expect(writeText).toHaveBeenCalledTimes(2);
        await act(async () =>
          outcome === "success"
            ? old.resolve()
            : old.reject(new Error("clipboard refused")),
        );
        expect(within(actionsOf("a1")).getByRole("status").textContent).toBe(
          "",
        );
        await act(async () => next.resolve());
        expect(within(actionsOf("a1")).getByRole("status").textContent).toBe(
          "Copied",
        );
      } finally {
        h.close();
      }
    },
  );

for (const kind of ["edit", "select", "regenerate", "feedback"] as const)
  for (const change of visitChanges)
    it.each(["success", "failure"] as const)(
      `isolates ${kind} reservations and late %s after ${change}`,
      async (outcome) => {
        const h = await actionVisit();
        const start = async (current = false) => {
          const actions = within(actionsOf(kind === "edit" ? "u1" : "a1"));
          if (kind === "edit") {
            fireEvent.click(actions.getByRole("button", { name: "Edit" }));
            fireEvent.change(actions.getByRole("textbox"), {
              target: { value: current ? "Edited here" : "Earlier edit" },
            });
            fireEvent.submit(actionsOf("u1").querySelector("form")!);
          } else {
            fireEvent.click(
              actions.getByRole("button", {
                name:
                  kind === "select"
                    ? current
                      ? "Next version"
                      : "Previous version"
                    : kind === "feedback"
                      ? current
                        ? "Bad response"
                        : "Good response"
                      : "Regenerate",
              }),
            );
          }
        };
        try {
          await start();
          await waitFor(() => expect(h.first.pending[kind]).toHaveLength(1));
          const old = h.first.pending[kind][0]!;
          await h.replace(change);
          const actions = within(actionsOf(kind === "edit" ? "u1" : "a1"));
          if (kind === "edit")
            expect(actions.queryByRole("textbox")).toBeNull();
          else
            expect(
              actions
                .getByRole("button", {
                  name:
                    kind === "select"
                      ? "Previous version"
                      : kind === "feedback"
                        ? "Good response"
                        : "Regenerate",
                })
                .getAttribute("aria-disabled"),
            ).not.toBe("true");
          await start(true);
          const index = h.current() === h.first ? 1 : 0;
          await waitFor(() =>
            expect(h.current().pending[kind]).toHaveLength(index + 1),
          );
          const next = h.current().pending[kind][index]!;
          await act(async () =>
            outcome === "success"
              ? old.resolve()
              : old.reject(new Error("old request failed")),
          );
          const current = within(actionsOf(kind === "edit" ? "u1" : "a1"));
          const busy = current.getByRole("button", {
            name:
              kind === "edit"
                ? "Send"
                : kind === "select"
                  ? "Next version"
                  : kind === "feedback"
                    ? "Bad response"
                    : "Regenerate",
          });
          expect(busy.getAttribute("aria-disabled")).toBe("true");
          if (kind === "feedback")
            expect(busy.getAttribute("aria-pressed")).toBe("false");
          if (kind === "edit")
            expect(current.getByRole("textbox")).toHaveProperty(
              "value",
              "Edited here",
            );
          expect(h.current().client.getSnapshot().problem).toBeNull();
          await act(async () => next.resolve());
          await waitFor(() => {
            if (kind === "edit")
              expect(within(actionsOf("u1")).queryByRole("textbox")).toBeNull();
            else
              expect(
                within(actionsOf("a1"))
                  .getByRole("button", {
                    name:
                      kind === "select"
                        ? "Previous version"
                        : kind === "feedback"
                          ? "Good response"
                          : "Regenerate",
                  })
                  .getAttribute("aria-disabled"),
              ).not.toBe("true");
          });
        } finally {
          h.close();
        }
      },
    );

it("Previous selects the earlier middle version and reads its authoritative text", async () => {
  const base = config();
  let index = 2;
  const select = vi.fn(async (input: { index: number }) => {
    index = input.index;
  });
  const client = createWaypointClient({
    ...base,
    versions: { edit: async () => {}, regenerate: async () => {}, select },
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [
          messages[0]!,
          {
            ...messages[1]!,
            content: `Reply version ${index}`,
            versionIndex: index,
            versionCount: 3,
          },
        ],
      }),
    },
  });
  await client.ready;
  try {
    render(<WaypointChat client={client} />);
    const previous = await within(actionsOf("a1")).findByRole("button", {
      name: "Previous version",
    });
    fireEvent.click(previous);
    await waitFor(() =>
      expect(select).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: "a1", index: 1 }),
      ),
    );
    expect(await screen.findByText("Reply version 1")).toBeTruthy();
    expect(screen.queryByText("Reply version 2")).toBeNull();
    expect(
      within(actionsOf("a1"))
        .getByRole("button", { name: "Previous version" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  } finally {
    client.dispose();
  }
});

it("keeps the editor, copy completion and reservation through an atomic restoration update", async () => {
  const copy = heldAction();
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn(() => copy.promise) },
    configurable: true,
  });
  const h = await actionVisit();
  try {
    const user = within(actionsOf("u1"));
    fireEvent.click(user.getByRole("button", { name: "Edit" }));
    const field = user.getByRole("textbox");
    fireEvent.change(field, { target: { value: "Kept draft" } });
    field.focus();
    fireEvent.click(
      within(actionsOf("a1")).getByRole("button", { name: "Copy" }),
    );
    await h.replace("atomic");
    expect(user.getByRole("textbox")).toBe(field);
    expect(field).toHaveProperty("value", "Kept draft");
    expect(document.activeElement).toBe(field);
    await act(async () => copy.resolve());
    expect(within(actionsOf("a1")).getByRole("status").textContent).toBe(
      "Copied",
    );
    fireEvent.submit(actionsOf("u1").querySelector("form")!);
    await waitFor(() => expect(h.first.pending.edit).toHaveLength(1));
    await h.replace("atomic");
    expect(
      user.getByRole("button", { name: "Send" }).getAttribute("aria-disabled"),
    ).toBe("true");
    expect(user.getByRole("textbox")).toBe(field);
    await act(async () => h.first.pending.edit[0]!.resolve());
    expect(user.queryByRole("textbox")).toBeNull();
  } finally {
    h.close();
  }
});

it("keeps an accepted rating out of another conversation with the same message id", async () => {
  const pending = heldAction();
  const feedback = vi.fn<(input: FeedbackInput) => Promise<void>>(
    () => pending.promise,
  );
  const shown = structuredClone(messages);
  shown[1] = { ...shown[1]!, versionIndex: 1, versionCount: 2 };
  const client = await chat({ shown, feedback });
  const sending = vi.spyOn(client, "sendFeedback");
  try {
    const first = actionsOf("a1");
    const good = await within(first).findByRole("button", {
      name: "Good response",
    });
    fireEvent.click(good);
    await waitFor(() => expect(feedback).toHaveBeenCalledOnce());
    expect(feedback.mock.calls[0]?.[0]).toMatchObject({
      conversationId: "conversation-a",
      messageId: "a1",
      versionIndex: 1,
    });
    await act(async () => {
      await client.switchConversation("conversation-b");
    });
    expect(first.isConnected).toBe(false);
    expect(actionsOf("a1")).not.toBe(first);
    const next = within(actionsOf("a1"));
    const nextGood = await next.findByRole("button", { name: "Good response" });
    expect(client.getSnapshot().conversationId).toBe("conversation-b");
    expect(nextGood.getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      pending.resolve();
      expect(await sending.mock.results[0]!.value).toBe(true);
    });
    expect(nextGood.getAttribute("aria-pressed")).toBe("false");
    expect(
      next
        .getByRole("button", { name: "Bad response" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
    expect(feedback).toHaveBeenCalledOnce();
  } finally {
    pending.resolve();
    sending.mockRestore();
    client.dispose();
  }
});
