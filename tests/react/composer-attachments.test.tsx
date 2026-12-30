// @vitest-environment jsdom
// The composer's file picker: what it offers, what it refuses, what it
// says and where the focus goes when a file is removed.
import { readFileSync } from "node:fs";
import { Profiler } from "react";
import { it, expect, afterEach, vi } from "vitest";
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
import { antdSkin } from "../../src/skin-antd/index";
import {
  ConversationReadError,
  createWaypointClient,
  type AttachmentPort,
  type ClientConfig,
  type StoragePort,
  type WaypointClient,
} from "../../src/core/client";
import type { Message, Reply } from "../../src/protocol/generated";
import { MAX_NAME_LENGTH } from "../../src/core/attachment-shape";
import { config } from "../support/client";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Holds every file read until the returned end() lets them settle. */
function holdReads(): () => void {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  class Held {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    result: ArrayBuffer = new ArrayBuffer(0);
    readAsArrayBuffer() {
      void gate.then(() => {
        this.onload?.();
      });
    }
  }
  vi.stubGlobal("FileReader", Held);
  return () => {
    release();
    vi.unstubAllGlobals();
  };
}

/** The words a control's own description carries. */
function describedBy(control: Element): string {
  return (control.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((each) => document.getElementById(each)?.textContent ?? "")
    .join(" ");
}

/** A storage port that starts with the given record for this account. */
function seededStorage(record: unknown): StoragePort {
  const at = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  const values = new Map<string, string>([[at, JSON.stringify(record)]]);
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
    },
    remove: (key) => {
      values.delete(key);
    },
  };
}

const file = (name: string, text: string, type = "text/plain") =>
  new File([text], name, { type });

function port(
  options: {
    accept?: readonly string[];
    maxBytes?: number;
    fail?: boolean;
    refuse?: boolean;
    sent?: Reply[];
  } = {},
): AttachmentPort {
  return {
    accept: options.accept,
    maxBytes: options.maxBytes,
    upload: async (data, context) => {
      if (options.refuse)
        throw { code: "refused", id: context.clientMessageId };
      if (options.fail) throw new Error("no storage");
      return { id: `file-${context.fileName}` };
    },
  };
}

async function chatWith(client: WaypointClient): Promise<{
  input: HTMLInputElement;
  status: () => string;
  said: () => string;
}> {
  render(<WaypointChat client={client} />);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Attach files" })).toBeTruthy(),
  );
  return {
    input: document.querySelector<HTMLInputElement>('input[type="file"]')!,
    status: () => document.querySelector(".wp-composer-status")!.textContent!,
    // Every word the composer says beside itself, in one text.
    said: () =>
      [...document.querySelectorAll(".wp-composer-status")]
        .map((each) => each.textContent ?? "")
        .join(" "),
  };
}

for (const failure of [null, "in-doubt"] as const)
  it(`shows unavailable files without suggesting withdrawal for an unknown ${failure} outcome`, async () => {
    await Promise.all([
      import("../../src/react/composer-attachments"),
      import("../../src/react/problem-messages"),
    ]);
    const base = config();
    const send = vi.fn(base.transport.send);
    const client = createWaypointClient({
      ...base,
      storage: seededStorage({
        revision: 1,
        draft: "",
        pending: [
          {
            id: "uncertain",
            content: "A delivery still awaiting confirmation",
            failure:
              failure === null ? null : { code: failure, id: "uncertain" },
            open: [],
            attachments: null,
          },
        ],
      }),
      attachments: port(),
      transport: { ...base.transport, send },
    });
    try {
      await client.ready;
      await chatWith(client);
      const pending = await screen.findByRole("article", { name: "You" });
      expect(pending.textContent).toContain(
        "We couldn't confirm what happened",
      );
      expect(pending.textContent).toContain("Files unavailable.");
      expect(pending.textContent).not.toContain("Withdraw");
      expect(
        within(pending).queryByRole("button", { name: "Withdraw" }),
      ).toBeNull();
      expect(
        within(pending).queryByRole("button", { name: "Retry" }),
      ).toBeNull();
      expect(send).not.toHaveBeenCalled();
    } finally {
      client.dispose();
    }
  });

for (const recovery of ["discard", "reselect"] as const)
  it(`blocks text-only sending after editing damaged restored files until ${recovery}`, async () => {
    await Promise.all([
      import("../../src/react/composer-attachments"),
      import("../../src/react/problem-messages"),
    ]);
    const base = config();
    const send = vi.fn(base.transport.send);
    const client = createWaypointClient({
      ...base,
      storage: seededStorage({
        revision: 1,
        draft: "",
        pending: [
          {
            id: "damaged",
            content: "Report with unavailable files",
            failure: { code: "retryable", id: "damaged" },
            open: [],
            attachments: [
              { name: "broken.txt", mediaType: "text/plain", size: -1 },
            ],
          },
        ],
      }),
      attachments: port(),
      transport: { ...base.transport, send },
    });
    try {
      await client.ready;
      const { input } = await chatWith(client);
      const pending = await screen.findByRole("article", { name: "You" });
      await waitFor(() =>
        expect(pending.textContent).toContain("Files not kept"),
      );
      expect(
        within(pending).queryByRole("button", { name: "Retry" }),
      ).toBeNull();
      fireEvent.click(
        within(pending).getByRole("button", { name: "Withdraw" }),
      );
      const restored = await screen.findByRole("region", {
        name: "Restored text",
      });
      fireEvent.click(within(restored).getByRole("button", { name: "Edit" }));
      const textbox = screen.getByRole("textbox", { name: "Message" });
      const sendButton = screen.getByRole("button", {
        name: "Send",
      }) as HTMLButtonElement;
      await waitFor(() => expect(sendButton.disabled).toBe(true));
      expect(describedBy(sendButton)).toContain("Pick the files again");
      act(() => textbox.focus());
      fireEvent.keyDown(textbox, { key: "Enter", code: "Enter" });
      await act(async () => {
        await Promise.resolve();
      });
      expect(send).not.toHaveBeenCalled();
      if (recovery === "discard") {
        fireEvent.click(
          within(restored).getByRole("button", { name: "Discard" }),
        );
      } else {
        fireEvent.change(input, {
          target: { files: [file("replacement.txt", "hello")] },
        });
        await waitFor(() =>
          expect(screen.getByText("replacement.txt")).toBeTruthy(),
        );
      }
      await waitFor(() => expect(sendButton.disabled).toBe(false));
      fireEvent.click(sendButton);
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0]![0]).toMatchObject({
        content: "Report with unavailable files",
      });
    } finally {
      client.dispose();
    }
  });

it("offers attachments only when the client has an upload port", async () => {
  const plain = createWaypointClient(config());
  await plain.ready;
  render(<WaypointChat client={plain} />);
  await screen.findByRole("textbox", { name: "Message" });
  expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
  plain.dispose();
});

it("lists a picked file with its size and says it was attached", async () => {
  const client = createWaypointClient({ ...config(), attachments: port() });
  await client.ready;
  const { input, status } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  expect(screen.getByText("5 B")).toBeTruthy();
  await waitFor(() => expect(status()).toContain("Added report.txt."));
  client.dispose();
});

it("refuses a file of a type the host does not take", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port({ accept: ["image/png"] }),
  });
  await client.ready;
  const { input, status } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(status()).toContain("report.txt"));
  expect(screen.queryByText("report.txt")).toBeNull();
  client.dispose();
});

it("refuses a file larger than the host allows", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port({ maxBytes: 4 }),
  });
  await client.ready;
  const { input, status } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(status()).toContain("report.txt"));
  expect(screen.queryByText("report.txt")).toBeNull();
  client.dispose();
});

it("removes a file, says so and hands the focus to the picker", async () => {
  const client = createWaypointClient({ ...config(), attachments: port() });
  await client.ready;
  const { input, status } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  const remove = screen.getByRole("button", { name: "Remove report.txt" });
  remove.focus();
  fireEvent.click(remove);
  await waitFor(() => expect(screen.queryByText("report.txt")).toBeNull());
  expect(status()).toContain("Removed report.txt.");
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Attach files" }),
    ),
  );
  client.dispose();
});

it("sends the picked files with the message", async () => {
  const sent: Reply[] = [];
  const uploads: { fileName: string; clientMessageId: string }[] = [];
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: {
      upload: async (data, context) => {
        uploads.push({
          fileName: context.fileName,
          clientMessageId: context.clientMessageId,
        });
        return { id: "file-1" };
      },
    },
    transport: {
      ...base.transport,
      send: async (reply) => {
        sent.push(reply as Reply);
        return { id: "stored" };
      },
    },
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Here is the report" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });
  await waitFor(() => expect(uploads).toHaveLength(1));
  expect(uploads[0]?.fileName).toBe("report.txt");
  expect(uploads[0]?.clientMessageId).toBe(
    (sent[0] as { clientMessageId: string }).clientMessageId,
  );
  expect((sent[0] as { attachments?: unknown }).attachments).toEqual([
    { id: "file-1", name: "report.txt", mediaType: "text/plain", size: 5 },
  ]);
  client.dispose();
});

it("shows a failed upload on the message, not below the composer", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: port({ fail: true }),
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Here is the report" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });
  const pending = await screen.findByRole("article", { name: "You" });
  await waitFor(() => expect(pending.textContent).toContain("Not sent"));
  expect(pending.textContent).toContain("report.txt");
  expect(pending.textContent).toContain("not uploaded");
  // The refusal belongs to the message, so it is not said below the
  // composer as well.
  const alert = document.querySelector('[role="alert"]')!;
  expect(alert.textContent ?? "").not.toContain("report.txt");
  client.dispose();
});

it("names the types it takes when it refuses a file", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port({ accept: ["image/png"] }),
  });
  await client.ready;
  const { input, status } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(status()).toContain("report.txt"));
  expect(status()).toContain("image/png");
  client.dispose();
});

it("names the size it allows when it refuses a file", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port({ maxBytes: 4 }),
  });
  await client.ready;
  const { input, status } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(status()).toContain("report.txt"));
  expect(status()).toContain("4 B");
  client.dispose();
});

it("takes a file whose type the host takes as a wildcard", async () => {
  const uploads: string[] = [];
  const client = createWaypointClient({
    ...config(),
    attachments: {
      accept: ["image/*"],
      upload: async (data, context) => {
        uploads.push(context.fileName);
        return { id: "file-1" };
      },
    },
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("shot.png", "x", "image/png")] },
  });
  await waitFor(() => expect(screen.getByText("shot.png")).toBeTruthy());
  client.dispose();
});

it("shows the files on their way to the host", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: {
      upload: async () => {
        await gate;
        return { id: "file-1" };
      },
    },
    transport: {
      ...base.transport,
      send: async () => ({ id: "stored" }),
    },
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Here is the report" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const pending = await screen.findByRole("article", { name: "You" });
  await waitFor(() => expect(pending.textContent).toContain("Uploading"));
  release();
  client.dispose();
});

it("sends the picked files with that message only", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: {
      upload: async () => {
        await gate;
        return { id: "file-1" };
      },
    },
    transport: {
      ...base.transport,
      send: async () => ({ id: "stored" }),
    },
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Here is the report" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  // A file picked while the message is on its way stays for the next one.
  fireEvent.change(input, {
    target: { files: [file("notes.txt", "later")] },
  });
  await waitFor(() => expect(screen.getByText("notes.txt")).toBeTruthy());
  release();
  // The message takes only the files it was given; the late one stays.
  await waitFor(() => expect(screen.queryByText("report.txt")).toBeNull());
  expect(screen.getByText("notes.txt")).toBeTruthy();
  client.dispose();
});

it("draws only the files the protocol allows, and links only a safe url", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      read: async () => ({
        protocol: "1.0",
        id: "conversation-a",
        title: "Chat",
        messages: [
          {
            id: "m1",
            role: "assistant",
            content: "Here is the report",
            blocks: [],
            createdAt: 100,
            // The host's read is untrusted: one entry is malformed.
            attachments: [
              {
                id: "file-1",
                name: "unsafe.txt",
                mediaType: "text/plain",
                size: 5,
                url: "javascript:alert(1)",
              },
              {
                id: "file-2",
                name: "notes.txt",
                mediaType: "text/plain",
                size: 5,
              },
              { name: "broken.txt", mediaType: "text/plain", size: 5 },
            ] as Message["attachments"],
          },
        ],
      }),
    },
  });
  await client.ready;
  render(<WaypointChat client={client} />);
  await screen.findByText("Here is the report");
  expect(screen.getByText("notes.txt")).toBeTruthy();
  expect(screen.queryByText("broken.txt")).toBeNull();
  expect(screen.queryByRole("link", { name: "unsafe.txt" })).toBeNull();
  expect(screen.getByText("unsafe.txt")).toBeTruthy();
  client.dispose();
});

it("keeps the picked files with the conversation they were picked in", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: port(),
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [],
      }),
    },
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  await act(async () => {
    await client.switchConversation("conversation-b");
  });
  expect(screen.queryByText("report.txt")).toBeNull();
  client.dispose();
});

it("offers no attachments in a form-fill conversation", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: port(),
    transport: {
      ...base.transport,
      read: async () => ({
        protocol: "1.0",
        id: "conversation-a",
        title: "Chat",
        mode: "form-fill",
        messages: [],
      }),
    },
  });
  await client.ready;
  render(<WaypointChat client={client} />);
  await screen.findByRole("textbox", { name: "Message" });
  expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
  client.dispose();
});

it("keeps the files when the message was held back", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: port(),
    contributions: [{ id: "hold", evaluate: async () => ({ hold: "hold" }) }],
    transport: {
      ...base.transport,
      send: async () => ({ id: "stored" }),
    },
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Here is the report" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });
  await waitFor(() =>
    expect(
      (screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement)
        .value,
    ).toBe("Here is the report"),
  );
  expect(screen.getByText("report.txt")).toBeTruthy();
  client.dispose();
});

it("removes the files with a word when the conversation takes a form", async () => {
  let formFill = false;
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: port(),
    formSession: {
      begin: () => ({ requestId: "form-1", fields: [] }),
      getSnapshot: () => ({ fields: [] }),
      cancel: () => {},
      dispose: () => {},
      // The form session's own contract is not under test here.
    } as never,
    transport: {
      ...base.transport,
      read: async () => ({
        protocol: "1.0",
        id: "conversation-a",
        title: "Chat",
        ...(formFill ? { mode: "form-fill" } : {}),
        messages: [],
      }),
    },
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  formFill = true;
  await act(async () => {
    await client.refresh();
  });
  // The files leave the moment the conversation becomes a form, and the
  // notice says so in the region that stays.
  expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
  expect(screen.queryByText("report.txt")).toBeNull();
  await waitFor(() => expect(screen.getByText(/takes a form/)).toBeTruthy());
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Fill this" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });
  await waitFor(() => expect(screen.queryByText(/takes a form/)).toBeNull());
  client.dispose();
});

it("drops and says a file whose read settled after the conversation changed", async () => {
  const uploads: string[] = [];
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: {
      upload: async (data, context) => {
        uploads.push(context.fileName);
        return { id: "file-1" };
      },
    },
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [],
      }),
      send: async () => ({ id: "stored" }),
    },
  });
  await client.ready;
  const { input, status } = await chatWith(client);
  const end = holdReads();
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(status()).toContain("Reading"));
  await act(async () => {
    await client.switchConversation("conversation-b");
  });
  end();
  await waitFor(() => expect(status()).toBe("Not added: report.txt."));
  expect(screen.queryByText("report.txt")).toBeNull();
  await waitFor(() => expect(uploads).toHaveLength(0));
  client.dispose();
});

it("carries the attachments in the bubble's part data", async () => {
  const seen: { message?: unknown; pending?: unknown }[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: {
      upload: async (data, context) => {
        await gate;
        return { id: `file-${context.fileName}` };
      },
    },
    transport: {
      ...base.transport,
      read: async () => ({
        protocol: "1.0",
        id: "conversation-a",
        title: "Chat",
        messages: [
          {
            id: "m1",
            role: "assistant",
            content: "Here is the report",
            blocks: [],
            createdAt: 100,
            attachments: [
              {
                id: "file-1",
                name: "notes.txt",
                mediaType: "text/plain",
                size: 5,
              },
            ],
          },
        ],
      }),
      send: async () => ({ id: "stored" }),
    },
  });
  await client.ready;
  render(
    <WaypointChat
      client={client}
      parts={{
        bubble: (props) => {
          seen.push(props.data as { message?: unknown; pending?: unknown });
          return props.children;
        },
      }}
    />,
  );
  await screen.findByText("Here is the report");
  const message = seen.find(
    (entry) => (entry as { message?: { id?: string } }).message?.id === "m1",
  ) as { message?: { attachments?: unknown[] } };
  expect(message.message?.attachments).toEqual([
    { id: "file-1", name: "notes.txt", mediaType: "text/plain", size: 5 },
  ]);
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Thanks" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });
  fireEvent.change(
    document.querySelector<HTMLInputElement>('input[type="file"]')!,
    { target: { files: [file("report.txt", "hello")] } },
  );
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Thanks" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => {
    const pending = seen.find((entry) => {
      const files = (entry as { pending?: { attachments?: unknown[] } }).pending
        ?.attachments;
      return Array.isArray(files) && files.length > 0;
    }) as { pending?: { attachments?: unknown[] } };
    expect(pending.pending?.attachments).toEqual([
      { name: "report.txt", mediaType: "text/plain", size: 5 },
    ]);
  });
  release();
  client.dispose();
});

it("names the files that did not fit and says the limit once", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port(),
  });
  await client.ready;
  const { input, status, said } = await chatWith(client);
  const many = Array.from({ length: 21 }, (_, at) =>
    file(`report-${at}.txt`, "x"),
  );
  fireEvent.change(input, { target: { files: many } });
  await waitFor(() => expect(status()).toContain("Not added: report-20.txt."));
  // The limit is said once, beside the composer, where it explains the
  // list above it.
  expect(said().match(/at most/g)).toHaveLength(1);
  expect(document.querySelectorAll(".wp-composer-files > li")).toHaveLength(20);
  client.dispose();
});

it("waits for a read before it sends", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port(),
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Here is the report" },
  });
  const end = holdReads();
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  const send = screen.getByRole("button", { name: "Send" });
  await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(true));
  // The send names the reading the composer waits on.
  expect(
    (send.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((each) => document.getElementById(each)?.textContent),
  ).toContain("Reading report.txt…");
  end();
  await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
  client.dispose();
});

it("names every file the reading line waits on", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port(),
  });
  await client.ready;
  const { input, status } = await chatWith(client);
  const end = holdReads();
  fireEvent.change(input, {
    target: { files: [file("a.txt", "a"), file("b.txt", "b")] },
  });
  await waitFor(() => expect(status()).toBe("Reading a.txt and b.txt…"));
  end();
  client.dispose();
});

it("says a file's size in the unit a person reads", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port(),
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("big.txt", "x".repeat(1024 * 1024 - 1))] },
  });
  await waitFor(() => expect(screen.getByText("1 MB")).toBeTruthy());
  client.dispose();
});

it("names only the files the reading line reads", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port({ accept: ["image/png"] }),
  });
  await client.ready;
  const { input, status } = await chatWith(client);
  const end = holdReads();
  fireEvent.change(input, {
    target: {
      files: [file("shot.png", "x", "image/png"), file("report.txt", "hello")],
    },
  });
  // The file the host does not take is refused before it is read, so the
  // reading line does not wait on it.
  await waitFor(() => expect(status()).toBe("Reading shot.png…"));
  end();
  client.dispose();
});

it("says to pick again a file that could not be read", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port(),
  });
  await client.ready;
  const { input, status } = await chatWith(client);
  class Unreadable {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsArrayBuffer() {
      this.onerror?.();
    }
  }
  vi.stubGlobal("FileReader", Unreadable);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() =>
    expect(status()).toBe("Not read: report.txt; pick it again."),
  );
  client.dispose();
});

it("keeps twenty files across two picks that overlap", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port(),
  });
  await client.ready;
  const { input, status, said } = await chatWith(client);
  const end = holdReads();
  fireEvent.change(input, {
    target: {
      files: Array.from({ length: 19 }, (_, at) =>
        file(`first-${at}.txt`, "x"),
      ),
    },
  });
  fireEvent.change(input, {
    target: {
      files: [
        file("late-a.txt", "x"),
        file("late-b.txt", "x"),
        file("late-c.txt", "x"),
      ],
    },
  });
  end();
  await waitFor(() =>
    expect(document.querySelectorAll(".wp-composer-files > li")).toHaveLength(
      20,
    ),
  );
  await waitFor(() => expect(status()).toContain("Not added:"));
  expect(said().match(/at most/g)).toHaveLength(1);
  client.dispose();
});

it("removes a file while the composer is full, which frees the pick button", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port(),
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: {
      files: Array.from({ length: 20 }, (_, at) =>
        file(`report-${at}.txt`, "x"),
      ),
    },
  });
  await waitFor(() =>
    expect(document.querySelectorAll(".wp-composer-files > li")).toHaveLength(
      20,
    ),
  );
  const attach = screen.getByRole("button", {
    name: "Attach files",
  }) as HTMLButtonElement;
  await waitFor(() => expect(attach.disabled).toBe(true));
  // The limit stops the pick, not the removal, and the button's
  // description names the reason beside the news.
  const described = (attach.getAttribute("aria-describedby") ?? "").split(" ");
  expect(described).toHaveLength(2);
  expect(
    described
      .map((each) => document.getElementById(each)?.textContent)
      .join(" "),
  ).toContain("A message can carry at most 20 files.");
  const remove = screen.getByRole("button", {
    name: "Remove report-0.txt",
  }) as HTMLButtonElement;
  expect(remove.disabled).toBe(false);
  fireEvent.click(remove);
  await waitFor(() =>
    expect(document.querySelectorAll(".wp-composer-files > li")).toHaveLength(
      19,
    ),
  );
  await waitFor(() => expect(attach.disabled).toBe(false));
  client.dispose();
});

it("says the site needs text with files where it does not take files alone", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port(),
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  const send = screen.getByRole("button", { name: "Send" });
  expect((send as HTMLButtonElement).disabled).toBe(true);
  // The send names the text this site needs.
  expect(
    (send.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((each) => document.getElementById(each)?.textContent),
  ).toContain("This site needs text with files.");
  client.dispose();
});
it("says the site needs text with files even when the composer is full", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port(),
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: {
      files: Array.from({ length: 20 }, (_, at) =>
        file(`report-${at}.txt`, "x"),
      ),
    },
  });
  await waitFor(() =>
    expect(document.querySelectorAll(".wp-composer-files > li")).toHaveLength(
      20,
    ),
  );
  const send = screen.getByRole("button", { name: "Send" });
  expect((send as HTMLButtonElement).disabled).toBe(true);
  // The send names the text it needs, not only the limit that stopped the
  // pick: both reasons hold and both are said, one after the other.
  await waitFor(() =>
    expect(describedBy(send)).toBe(
      "A message can carry at most 20 files. This site needs text with files.",
    ),
  );
  client.dispose();
});

it("says the site needs text with files, and only that, when the pick is not stopped", async () => {
  const client = createWaypointClient({
    ...config(),
    attachments: port(),
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "x")] },
  });
  await waitFor(() =>
    expect(document.querySelectorAll(".wp-composer-files > li")).toHaveLength(
      1,
    ),
  );
  const send = screen.getByRole("button", { name: "Send" });
  expect((send as HTMLButtonElement).disabled).toBe(true);
  // One reason holds, so it is said alone: no room is left before the
  // words and none after them.
  await waitFor(() =>
    expect(describedBy(send)).toBe("This site needs text with files."),
  );
  client.dispose();
});
it("clears the composer once the row is queued, while the upload waits", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: {
      upload: async () => {
        await gate;
        return { id: "file-1" };
      },
    },
    transport: {
      ...base.transport,
      send: async () => ({ id: "stored" }),
    },
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Here is the report" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  // The composer is empty while the upload still waits for the host.
  await waitFor(() =>
    expect(document.querySelectorAll(".wp-composer-files > li")).toHaveLength(
      0,
    ),
  );
  expect(
    (screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement)
      .value,
  ).toBe("");
  release();
  client.dispose();
});

it("says the conversation is unavailable once", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: port(),
    transport: {
      ...base.transport,
      read: async (id) => {
        if (id === "conversation-b") throw new ConversationReadError(id, 404);
        return {
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [],
        };
      },
    },
  });
  await client.ready;
  render(<WaypointChat client={client} />);
  await act(async () => {
    await client.switchConversation("conversation-b");
  });
  await waitFor(() =>
    expect(document.body.textContent).toContain(
      "This conversation is unavailable",
    ),
  );
  // The sentence is said once, by the alert that carries the reload.
  expect(
    document.body.textContent?.match(/This conversation is unavailable/g),
  ).toHaveLength(1);
  // The picker names it, so its own reason does not say it again.
  const pick = await screen.findByRole("button", { name: "Attach files" });
  expect(
    (pick.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((each) => document.getElementById(each)?.textContent ?? "")
      .join(" "),
  ).toContain("This conversation is unavailable");
  client.dispose();
});

for (const [skinName, skin] of [
  ["default", {}],
  ["antd", antdSkin],
] as const) {
  for (const scenario of [
    {
      name: "uncertain unavailable stored files",
      code: "in-doubt",
      unavailable: true,
      stored: true,
      files: true,
      sentence: "Files unavailable.",
    },
    {
      name: "lost stored files",
      code: "attachments-lost",
      unavailable: true,
      stored: true,
      files: true,
      sentence: "Files not kept. Withdraw, then pick them again.",
    },
    {
      name: "lost named files",
      code: "attachments-lost",
      unavailable: true,
      stored: false,
      files: true,
      sentence: "Files not kept. Withdraw, then pick report.txt again.",
    },
    {
      name: "uncertain unavailable named files",
      code: "in-doubt",
      unavailable: true,
      stored: false,
      files: true,
      sentence: "Files unavailable.",
    },
    {
      name: "text-only failure",
      code: "unavailable",
      unavailable: false,
      stored: false,
      files: false,
      sentence: null,
    },
    {
      name: "available stored files",
      code: "unavailable",
      unavailable: false,
      stored: true,
      files: true,
      sentence: null,
    },
  ] as const)
    it(`${skinName} describes ${scenario.name} once on every pending control`, async () => {
      const client = createWaypointClient({
        ...config(),
        storage: seededStorage({
          revision: 1,
          draft: "",
          pending: [
            {
              id: "m1",
              content: "Here is the report",
              failure: { code: scenario.code, id: "m1" },
              attachmentsUnavailable: scenario.unavailable,
              open: [],
              ...(scenario.files && {
                attachments: [
                  {
                    ...(scenario.stored && { id: "file-1" }),
                    name: "report.txt",
                    mediaType: "text/plain",
                    size: 5,
                  },
                ],
              }),
            },
          ],
        }),
        attachments: port(),
      });
      try {
        await client.ready;
        render(
          <WaypointChat
            client={client}
            {...skin}
            parts={{
              failedSendControls: ({ children, data }) => (
                <div data-host-description={data?.describedBy}>{children}</div>
              ),
            }}
          />,
        );
        const row = await screen.findByRole("article", { name: "You" });
        const status = row.querySelector("[data-pending-status]")!;
        const files = row.querySelector(".wp-attachment-line");
        if (scenario.sentence) {
          expect(files?.textContent).toContain(scenario.sentence);
          expect(row.querySelectorAll(".wp-attachment-line")).toHaveLength(1);
        } else expect(files).toBeNull();
        const expectedIds = [status.id, ...(files ? [files.id] : [])];
        const buttons = within(row).getAllByRole("button");
        expect(buttons.length).toBeGreaterThan(0);
        for (const button of buttons) {
          const ids = button.getAttribute("aria-describedby")?.split(" ");
          expect(ids).toEqual(expectedIds);
          expect(new Set(ids).size).toBe(expectedIds.length);
          for (const id of ids ?? [])
            expect(document.getElementById(id)).not.toBeNull();
          expect(describedBy(button)).toBe(
            [status.textContent, files?.textContent].filter(Boolean).join(" "),
          );
        }
        expect(
          row
            .querySelector("[data-host-description]")
            ?.getAttribute("data-host-description"),
        ).toBe(expectedIds.join(" "));
        expect(within(row).queryByRole("alert")).toBeNull();
      } finally {
        client.dispose();
      }
    });

  it(`${skinName} describes the existing alert after restored file text changes`, async () => {
    const client = createWaypointClient({
      ...config(),
      storage: seededStorage({
        revision: 1,
        draft: "",
        pending: [
          {
            id: "m1",
            content: "Here is the report",
            failure: { code: "unavailable", id: "m1" },
            open: [],
            attachments: [
              { name: "report.txt", mediaType: "text/plain", size: 5 },
            ],
          },
        ],
      }),
      attachments: port(),
    });
    try {
      await client.ready;
      render(<WaypointChat client={client} {...skin} />);
      const row = await screen.findByRole("article", { name: "You" });
      expect(within(row).queryByRole("alert")).toBeNull();
      await act(async () => {
        await client.retry("m1");
      });
      const alert = within(row).getByRole("alert");
      expect(alert.textContent).toBe(
        "Files not kept. Withdraw, then pick report.txt again.",
      );
      expect(row.querySelectorAll(".wp-attachment-line")).toHaveLength(1);
      const status = row.querySelector("[data-pending-status]")!;
      for (const button of within(row).getAllByRole("button")) {
        const ids = button.getAttribute("aria-describedby")!.split(" ");
        expect(ids).toEqual([status.id, alert.id]);
        for (const id of ids)
          expect(document.getElementById(id)).not.toBeNull();
      }
    } finally {
      client.dispose();
    }
  });
}

it("offers no retry for a row whose files are no longer held", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    storage: seededStorage({
      revision: 1,
      draft: "",
      pending: [
        {
          id: "m1",
          content: "Here is the report",
          failure: { code: "attachments-lost", id: "m1" },
          open: [],
          attachments: [
            { name: "report.txt", mediaType: "text/plain", size: 5 },
          ],
        },
      ],
    }),
    attachments: { upload: async () => ({ id: "file-1" }) },
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [],
      }),
    },
  });
  await client.ready;
  render(<WaypointChat client={client} />);
  const pending = await screen.findByRole("article", { name: "You" });
  await waitFor(() => expect(pending.textContent).toContain("Files not kept"));
  expect(pending.textContent.match(/Files not kept\./g)).toHaveLength(1);
  expect(pending.textContent).toContain(
    "Files not kept. Withdraw, then pick report.txt again.",
  );
  await waitFor(() =>
    expect(within(pending).queryByRole("button", { name: "Retry" })).toBeNull(),
  );
  expect(
    within(pending).getByRole("button", { name: "Withdraw" }),
  ).toBeTruthy();
  client.dispose();
});

it("says the lost-files words when the files line has nothing to name", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    storage: seededStorage({
      revision: 1,
      draft: "",
      pending: [
        {
          id: "m1",
          content: "Here is the report",
          failure: { code: "attachments-lost", id: "m1" },
          open: [],
          attachments: [
            {
              id: "file-1",
              name: "report.txt",
              mediaType: "text/plain",
              size: 5,
            },
          ],
        },
      ],
    }),
    attachments: { upload: async () => ({ id: "file-1" }) },
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [],
      }),
    },
  });
  await client.ready;
  render(<WaypointChat client={client} />);
  const pending = await screen.findByRole("article", { name: "You" });
  // Every file the row carries is stored, so the files line has no one to
  // name: the row's own words carry the outcome, once, and no retry is
  // offered for files that must be picked again.
  await waitFor(() =>
    expect(pending.textContent).toContain(
      "Files not kept. Withdraw, then pick them again.",
    ),
  );
  expect(pending.textContent.match(/Files not kept\./g)).toHaveLength(1);
  expect(pending.textContent).not.toContain("pick report.txt again");
  await waitFor(() =>
    expect(within(pending).queryByRole("button", { name: "Retry" })).toBeNull(),
  );
  expect(
    within(pending).getByRole("button", { name: "Withdraw" }),
  ).toBeTruthy();
  client.dispose();
});

it("announces the files of a row that loses them", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    storage: seededStorage({
      revision: 1,
      draft: "",
      pending: [
        {
          id: "m1",
          content: "Here is the report",
          failure: { code: "unavailable", id: "m1" },
          open: [],
          attachments: [
            { name: "report.txt", mediaType: "text/plain", size: 5 },
          ],
        },
      ],
    }),
    attachments: { upload: async () => ({ id: "file-1" }) },
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [],
      }),
    },
  });
  await client.ready;
  render(<WaypointChat client={client} />);
  const pending = await screen.findByRole("article", { name: "You" });
  await waitFor(() => expect(pending.textContent).toContain("not uploaded"));
  await act(async () => {
    fireEvent.click(within(pending).getByRole("button", { name: "Retry" }));
  });
  // The row's files are gone for good: the row says so where it is
  // announced.
  await waitFor(() =>
    expect(within(pending).getByRole("alert").textContent).toContain(
      "Files not kept",
    ),
  );
  expect(pending.textContent.match(/Files not kept\./g)).toHaveLength(1);
  client.dispose();
});

it("names the files to pick again on a withdrawn message", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    storage: seededStorage({
      revision: 1,
      draft: "",
      pending: [],
      restored: [
        { id: "r1", content: "Here is the report", files: ["report.txt"] },
      ],
    }),
    attachments: { upload: async () => ({ id: "file-1" }) },
  });
  await client.ready;
  render(<WaypointChat client={client} />);
  await screen.findByText("Here is the report");
  expect(screen.getByText("Pick report.txt again.")).toBeTruthy();
  client.dispose();
});

it("drops a file whose read settled after the conversation changed", async () => {
  let formFill = false;
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: port(),
    formSession: {
      begin: () => ({ requestId: "form-1", fields: [] }),
      getSnapshot: () => ({ fields: [] }),
      cancel: () => {},
      dispose: () => {},
      // The form session's own contract is not under test here.
    } as never,
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        ...(formFill ? { mode: "form-fill" } : {}),
        messages: [],
      }),
    },
  });
  await client.ready;
  const { input, status } = await chatWith(client);
  const end = holdReads();
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(status()).toContain("Reading report.txt"));
  formFill = true;
  await act(async () => {
    await client.switchConversation("conversation-b");
  });
  end();
  // The picker's own region is gone with the form; the files were
  // dropped, and the conversation they were picked in is not the one that
  // says so.
  expect(screen.queryByText("report.txt")).toBeNull();
  expect(screen.queryByText(/takes a form/)).toBeNull();
  client.dispose();
});

it("says a row whose files never reached the site differently", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    storage: seededStorage({
      revision: 1,
      draft: "",
      pending: [
        {
          id: "m1",
          content: "Here is the report",
          failure: { code: "unavailable", id: "m1" },
          open: [],
          attachments: [
            { name: "report.txt", mediaType: "text/plain", size: 5 },
          ],
        },
      ],
    }),
    attachments: { upload: async () => ({ id: "file-1" }) },
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [],
      }),
    },
  });
  await client.ready;
  render(<WaypointChat client={client} />);
  const pending = await screen.findByRole("article", { name: "You" });
  await waitFor(() =>
    expect(pending.textContent).toContain("report.txt not uploaded. Retry."),
  );
  client.dispose();
});

it("offers no retry for a file the site refused", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: port({ refuse: true }),
    transport: {
      ...base.transport,
      send: async () => ({ id: "stored" }),
    },
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Here is the report" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });
  const pending = await screen.findByRole("article", { name: "You" });
  await waitFor(() => expect(pending.textContent).toContain("did not accept"));
  // The line that names the files carries the rule that wraps them.
  expect(pending.querySelector(".wp-attachment-line")?.textContent).toContain(
    "report.txt",
  );
  // The way out is to withdraw the message and pick another file.
  expect(pending.textContent).toContain("Withdraw, then pick another file.");
  await waitFor(() =>
    expect(within(pending).queryByRole("button", { name: "Retry" })).toBeNull(),
  );
  expect(
    within(pending).getByRole("button", { name: "Withdraw" }),
  ).toBeTruthy();
  client.dispose();
});

it("offers a retry when the store could not be reached", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: port({ fail: true }),
    transport: {
      ...base.transport,
      send: async () => ({ id: "stored" }),
    },
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Here is the report" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });
  const pending = await screen.findByRole("article", { name: "You" });
  await waitFor(() => expect(pending.textContent).toContain("not uploaded"));
  // A store that could not be reached may be reachable again, so the row
  // can be tried once more.
  expect(within(pending).getByRole("button", { name: "Retry" })).toBeTruthy();
  client.dispose();
});

it("refuses a file whose host says the client-only code", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: {
      upload: async () => {
        throw { code: "attachments-lost", id: "host-side" };
      },
    },
    transport: {
      ...base.transport,
      send: async () => ({ id: "stored" }),
    },
  });
  await client.ready;
  const { input } = await chatWith(client);
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Here is the report" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });
  const pending = await screen.findByRole("article", { name: "You" });
  await waitFor(() => expect(pending.textContent).toContain("Not sent"));
  expect(pending.textContent).toContain("did not accept");
  client.dispose();
});

it("wraps the lines that name files", async () => {
  const css = readFileSync("src/react/styles.css", "utf8");
  // A long name wraps instead of widening the row it sits in.
  expect(css).toMatch(
    /\.waypoint \.wp-composer-status,\s*\.waypoint \.wp-attachment-line\s*\{\s*overflow-wrap: anywhere;/,
  );
  const base = config();
  const client = createWaypointClient({
    ...base,
    storage: seededStorage({
      revision: 1,
      draft: "",
      pending: [],
      restored: [
        { id: "r1", content: "Here is the report", files: ["report.txt"] },
      ],
    }),
    attachments: { upload: async () => ({ id: "file-1" }) },
  });
  await client.ready;
  render(<WaypointChat client={client} />);
  await screen.findByText("Here is the report");
  // The line that names the files to pick again carries the rule.
  expect(screen.getByText("Pick report.txt again.").className).toBe(
    "wp-attachment-line",
  );
  client.dispose();
});

it("says a row the site asked to wait for with its own words", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    storage: seededStorage({
      revision: 1,
      draft: "",
      pending: [
        {
          id: "m1",
          content: "Here is the report",
          failure: { code: "rate-limited", id: "m1" },
          open: [],
          attachments: [
            { name: "report.txt", mediaType: "text/plain", size: 5 },
          ],
        },
      ],
    }),
    attachments: { upload: async () => ({ id: "file-1" }) },
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [],
      }),
    },
  });
  await client.ready;
  render(<WaypointChat client={client} />);
  const pending = await screen.findByRole("article", { name: "You" });
  await waitFor(() =>
    expect(pending.textContent).toContain(
      "report.txt not uploaded yet; wait, then retry.",
    ),
  );
  client.dispose();
});

it("drops files whose read settled after the same conversation took a form", async () => {
  let formFill = false;
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: port(),
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        ...(formFill ? { mode: "form-fill" } : {}),
        messages: [],
      }),
    },
  });
  await client.ready;
  const { input, status } = await chatWith(client);
  const end = holdReads();
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(status()).toContain("Reading"));
  formFill = true;
  await act(async () => {
    await client.refresh();
  });
  end();
  // With a form, the picker itself is gone; the notice that stays says
  // the files were dropped, and none was added.
  expect(screen.queryByText("report.txt")).toBeNull();
  await waitFor(() => expect(status()).toContain("takes a form"));
  client.dispose();
});

it("clears the form notice when the conversation stops taking a form", async () => {
  let formFill = false;
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: port(),
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        ...(formFill ? { mode: "form-fill" } : {}),
        messages: [],
      }),
    },
  });
  await client.ready;
  const { input, status } = await chatWith(client);
  const end = holdReads();
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(status()).toContain("Reading"));
  formFill = true;
  await act(async () => {
    await client.refresh();
  });
  // The read was open when the conversation took a form: the notice
  // stays even though no file had landed.
  await waitFor(() => expect(screen.getByText(/takes a form/)).toBeTruthy());
  end();
  formFill = false;
  await act(async () => {
    await client.refresh();
  });
  await waitFor(() => expect(screen.queryByText(/takes a form/)).toBeNull());
  client.dispose();
});

it("starts the picker's news over on a new conversation", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: port({ accept: ["text/plain"] }),
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [],
      }),
    },
  });
  await client.ready;
  const { input, status } = await chatWith(client);
  const end = holdReads();
  fireEvent.change(input, {
    target: {
      files: [file("photo.png", "x", "image/png"), file("report.txt", "hello")],
    },
  });
  await waitFor(() => expect(status()).toContain("Reading"));
  await act(async () => {
    await client.switchConversation("conversation-b");
  });
  expect(status()).toBe("");
  end();
  await waitFor(() =>
    expect(status()).toBe(
      "The site takes text/plain, not photo.png. Not added: report.txt.",
    ),
  );
  client.dispose();
});

it("keeps the storage capability notice alongside failures, successful sends and another conversation", async () => {
  await Promise.all([
    import("../../src/react/composer-attachments"),
    import("../../src/react/problem-messages"),
  ]);
  vi.stubGlobal("navigator", { locks: undefined });
  const client = createWaypointClient({
    ...config(),
    storage: seededStorage({ revision: 1, draft: "", pending: [] }),
    attachments: port(),
  });
  try {
    await client.ready;
    await chatWith(client);
    const notice = () =>
      screen.getByText(/Concurrent writers are not safely supported/);
    expect(notice()).toBeTruthy();
    await act(async () => {
      client.report({ code: "refused", id: "separate-problem" });
    });
    expect(client.getSnapshot().problem).toEqual({
      code: "refused",
      id: "separate-problem",
    });
    expect(notice()).toBeTruthy();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "refused",
    );
    await act(async () => {
      await client.setDraft("A successful message");
      await client.send();
    });
    await waitFor(() => expect(client.getSnapshot().sending).toBe(false));
    expect(notice()).toBeTruthy();
    await act(async () => {
      await client.switchConversation("conversation-b");
    });
    expect(notice()).toBeTruthy();
  } finally {
    client.dispose();
  }
});

it("offers Discard for a damaged restored source that still blocks the draft", async () => {
  await Promise.all([
    import("../../src/react/composer-attachments"),
    import("../../src/react/problem-messages"),
  ]);
  const base = config();
  const send = vi.fn(base.transport.send);
  const client = createWaypointClient({
    ...base,
    storage: seededStorage({
      revision: 1,
      draft: "Keep this draft",
      pending: [],
      draftAttachmentSources: ["r1"],
      restored: [{ id: "r1", content: 5 }],
    }),
    attachments: port(),
    transport: { ...base.transport, send },
  });
  try {
    await client.ready;
    await chatWith(client);
    const restoredRegion = await screen.findByRole("region", {
      name: "Restored text",
    });
    const sendButton = screen.getByRole("button", {
      name: "Send",
    }) as HTMLButtonElement;
    expect(sendButton.disabled).toBe(true);
    expect(
      screen.getByText(
        "Pick the files again, or discard the restored item to send the text without files.",
      ),
    ).toBeTruthy();
    fireEvent.click(
      within(restoredRegion).getByRole("button", { name: "Discard" }),
    );
    await waitFor(() => expect(sendButton.disabled).toBe(false));
    fireEvent.click(sendButton);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]![0]).toMatchObject({
      content: "Keep this draft",
    });
  } finally {
    client.dispose();
  }
});

for (const recovery of ["discard", "reselect"] as const)
  it(`keeps dismissed uncertain text blocked until ${recovery}`, async () => {
    await Promise.all([
      import("../../src/react/composer-attachments"),
      import("../../src/react/problem-messages"),
    ]);
    const base = config();
    const send = vi.fn(base.transport.send);
    const client = createWaypointClient({
      ...base,
      storage: seededStorage({
        revision: 1,
        draft: "",
        pending: [
          {
            id: "uncertain",
            content: "Keep uncertain text",
            failure: { code: "in-doubt", id: "uncertain" },
            open: [],
            attachments: null,
          },
        ],
      }),
      attachments: port(),
      transport: { ...base.transport, send },
    });
    try {
      await client.ready;
      const { input } = await chatWith(client);
      await act(async () => {
        await client.retry("uncertain");
      });
      expect(client.getSnapshot().problem).toMatchObject({
        code: "attachments-lost",
        id: "uncertain",
      });
      const pending = screen.getByRole("article", { name: "You" });
      expect(pending.textContent).toContain(
        "We couldn't confirm what happened",
      );
      expect(
        within(pending).queryByRole("button", { name: "Withdraw" }),
      ).toBeNull();
      fireEvent.click(within(pending).getByRole("button", { name: "Dismiss" }));
      const restoredRegion = await screen.findByRole("region", {
        name: "Restored text",
      });
      expect(restoredRegion.textContent).toContain("Keep uncertain text");
      fireEvent.click(
        within(restoredRegion).getByRole("button", { name: "Edit" }),
      );
      const sendButton = screen.getByRole("button", {
        name: "Send",
      }) as HTMLButtonElement;
      await waitFor(() => expect(sendButton.disabled).toBe(true));
      act(() => screen.getByRole("textbox", { name: "Message" }).focus());
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), {
        key: "Enter",
        code: "Enter",
      });
      expect(send).not.toHaveBeenCalled();
      if (recovery === "discard")
        fireEvent.click(
          within(restoredRegion).getByRole("button", { name: "Discard" }),
        );
      else {
        fireEvent.change(input, {
          target: { files: [file("replacement.txt", "hello")] },
        });
        await screen.findByText("replacement.txt");
      }
      await waitFor(() => expect(sendButton.disabled).toBe(false));
      fireEvent.click(sendButton);
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0]![0]).toMatchObject({
        content: "Keep uncertain text",
      });
    } finally {
      client.dispose();
    }
  });

const ALLOWED = ["plans", "flows", "widgets", "attachment-only-messages"];

/** A client whose host takes messages of files alone, with what it got. */
function allowedHost(extra: Partial<ClientConfig> = {}) {
  const base = config();
  const sent: Reply[] = [];
  const uploads: string[] = [];
  const client = createWaypointClient({
    ...base,
    attachments: {
      upload: async (_data, context) => {
        uploads.push(context.fileName);
        return { id: `file-${context.fileName}` };
      },
    },
    ...extra,
    transport: {
      ...base.transport,
      negotiate: async () => ({ protocol: "1.0", capabilities: ALLOWED }),
      send: async (reply) => {
        sent.push(reply as Reply);
        return { id: "stored" };
      },
      ...extra.transport,
    },
  });
  return { client, sent, uploads };
}

const sendButton = () =>
  screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
const messageField = () =>
  screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
const listedFiles = () =>
  [...document.querySelectorAll(".wp-composer-files > li")].map(
    (li) => li.textContent ?? "",
  );

async function pick(input: HTMLInputElement, name = "report.txt") {
  fireEvent.change(input, { target: { files: [file(name, "hello")] } });
  await waitFor(() => expect(screen.getByText(name)).toBeTruthy());
}

it("sends picked files without text when the host takes them", async () => {
  const { client, sent, uploads } = allowedHost();
  await client.ready;
  const { input } = await chatWith(client);
  await pick(input);
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  await act(async () => {
    fireEvent.click(sendButton());
  });
  await waitFor(() => expect(sent).toHaveLength(1));
  expect((sent[0] as { content: string }).content).toBe("");
  expect((sent[0] as { attachments?: unknown }).attachments).toEqual([
    {
      id: "file-report.txt",
      name: "report.txt",
      mediaType: "text/plain",
      size: 5,
    },
  ]);
  expect(uploads).toEqual(["report.txt"]);
  await waitFor(() => expect(listedFiles()).toEqual([]));
  client.dispose();
});

it("sends picked files without text on Enter", async () => {
  const { client, sent } = allowedHost();
  await client.ready;
  const { input } = await chatWith(client);
  await pick(input);
  await act(async () => {
    messageField().focus();
    fireEvent.keyDown(messageField(), { key: "Enter", code: "Enter" });
  });
  await waitFor(() => expect(sent).toHaveLength(1));
  expect((sent[0] as { content: string }).content).toBe("");
  client.dispose();
});

it("sends a whitespace-only draft with files as typed", async () => {
  const { client, sent } = allowedHost();
  await client.ready;
  const { input } = await chatWith(client);
  await pick(input);
  fireEvent.change(messageField(), { target: { value: "  " } });
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  await act(async () => {
    fireEvent.click(sendButton());
  });
  await waitFor(() => expect(sent).toHaveLength(1));
  expect((sent[0] as { content: string }).content).toBe("  ");
  expect((sent[0] as { attachments?: unknown[] }).attachments).toHaveLength(1);
  client.dispose();
});

it("keeps Send off with neither text nor files where files alone may be sent", async () => {
  const { client, sent } = allowedHost();
  await client.ready;
  await chatWith(client);
  expect(sendButton().disabled).toBe(true);
  await act(async () => {
    messageField().focus();
    fireEvent.keyDown(messageField(), { key: "Enter", code: "Enter" });
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(sent).toHaveLength(0);
  client.dispose();
});

it("waits for a file still being read, then sends it alone", async () => {
  const { client, sent } = allowedHost();
  await client.ready;
  const { input } = await chatWith(client);
  const end = holdReads();
  fireEvent.change(input, {
    target: { files: [file("report.txt", "hello")] },
  });
  await waitFor(() => expect(describedBy(sendButton())).toContain("Reading"));
  expect(sendButton().disabled).toBe(true);
  await act(async () => {
    messageField().focus();
    fireEvent.keyDown(messageField(), { key: "Enter", code: "Enter" });
  });
  expect(sent).toHaveLength(0);
  end();
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  client.dispose();
});

it("keeps the files and draft when a contribution holds a send of files alone", async () => {
  const { client, sent } = allowedHost({
    contributions: [{ id: "hold", evaluate: async () => ({ hold: "hold" }) }],
  });
  await client.ready;
  const { input } = await chatWith(client);
  await pick(input);
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  await act(async () => {
    fireEvent.click(sendButton());
  });
  await waitFor(() => expect(client.getSnapshot().sending).toBe(false));
  expect(sent).toHaveLength(0);
  expect(listedFiles()).toHaveLength(1);
  expect(messageField().value).toBe("");
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  client.dispose();
});

it("names no text requirement where files alone may be sent", async () => {
  const { client } = allowedHost();
  await client.ready;
  const { input } = await chatWith(client);
  await pick(input);
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  expect(describedBy(sendButton())).not.toMatch(/text/);
  expect(document.body.textContent).not.toMatch(/needs text/);
  client.dispose();
});

it("says in Simplified Chinese that the site needs text with files", async () => {
  const client = createWaypointClient({ ...config(), attachments: port() });
  await client.ready;
  render(<WaypointChat client={client} locale="zh-CN" />);
  await screen.findByRole("button", { name: "添加文件" });
  fireEvent.change(
    document.querySelector<HTMLInputElement>('input[type="file"]')!,
    { target: { files: [file("report.txt", "hello")] } },
  );
  await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());
  const send = screen.getByRole("button", { name: "发送" });
  await waitFor(() =>
    expect(describedBy(send)).toBe("本站要求附件消息带有文字。"),
  );
  client.dispose();
});

it("turns Send off again when the host stops taking files alone", async () => {
  let calls = 0;
  let expire = false;
  const base = config();
  const client = createWaypointClient({
    ...base,
    attachments: port(),
    transport: {
      ...base.transport,
      negotiate: async () => {
        calls++;
        return {
          protocol: "1.0",
          capabilities: calls === 1 ? ALLOWED : ["plans", "flows", "widgets"],
          agreementId: `agreement-${calls}`,
        };
      },
      send: async (reply) => {
        if (expire) {
          expire = false;
          throw { code: "agreement-expired", id: "binding" };
        }
        return { id: reply.clientReplyId };
      },
    },
  });
  await client.ready;
  const { input } = await chatWith(client);
  await pick(input);
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  expire = true;
  await act(async () => {
    await client.reply({
      kind: "message",
      clientReplyId: "earlier",
      clientMessageId: "earlier",
      content: "Earlier",
    });
  });
  await waitFor(() =>
    expect(client.getSnapshot().capabilities).not.toContain(
      "attachment-only-messages",
    ),
  );
  await waitFor(() => expect(sendButton().disabled).toBe(true));
  await waitFor(() =>
    expect(describedBy(sendButton())).toBe("This site needs text with files."),
  );
  client.dispose();
});

it("keeps the draft and files when the client refuses a file of a message without text", async () => {
  const { client, sent, uploads } = allowedHost();
  await client.ready;
  const { input } = await chatWith(client);
  // One character over the longest name the client sends.
  const name = `${"n".repeat(MAX_NAME_LENGTH - 3)}.txt`;
  await pick(input, name);
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  await act(async () => {
    fireEvent.click(sendButton());
  });
  await screen.findByText("The site refused this request.");
  expect(client.getSnapshot().problem).toEqual({
    code: "refused",
    id: "attachments",
  });
  expect(sent).toHaveLength(0);
  expect(uploads).toHaveLength(0);
  expect(listedFiles()).toHaveLength(1);
  expect(messageField().value).toBe("");
  client.dispose();
});

it("says nothing about text before the site has answered", async () => {
  let answer!: () => void;
  const base = config();
  const sent: Reply[] = [];
  const client = createWaypointClient({
    ...base,
    attachments: port(),
    transport: {
      ...base.transport,
      negotiate: () =>
        new Promise((resolve) => {
          answer = () => resolve({ protocol: "1.0", capabilities: ALLOWED });
        }),
      send: async (reply) => {
        sent.push(reply as Reply);
        return { id: "stored" };
      },
    },
  });
  // Not awaiting client.ready: it waits for the negotiation held here.
  const { input } = await chatWith(client);
  await pick(input);
  expect(sendButton().disabled).toBe(true);
  await act(async () => {
    messageField().focus();
    fireEvent.keyDown(messageField(), { key: "Enter", code: "Enter" });
  });
  expect(sent).toHaveLength(0);
  expect(document.body.textContent).not.toMatch(/needs text/);
  await act(async () => {
    answer();
    await client.ready;
  });
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  client.dispose();
});

/** What every commit of the chat showed, read before its effects ran. */
function commits(client: WaypointClient) {
  const seen: {
    conversationId: string;
    mode: string | undefined;
    sendDisabled: boolean | undefined;
    restoredBlock: boolean;
    restoredDraft: boolean;
    listed: string[];
  }[] = [];
  const onRender = () => {
    const snapshot = client.getSnapshot();
    seen.push({
      conversationId: snapshot.conversationId,
      mode: snapshot.conversation?.mode,
      sendDisabled: screen.queryByRole<HTMLButtonElement>("button", {
        name: "Send",
      })?.disabled,
      restoredBlock: !!screen.queryByText(/Pick the files again/),
      restoredDraft: !!snapshot.draftAttachmentsUnavailable,
      listed: listedFiles(),
    });
  };
  return { seen, onRender };
}

it("never offers a send of files alone in a conversation that turned to form-fill", async () => {
  let formFill = false;
  const { client, sent } = allowedHost({
    formSession: {
      begin: () => ({ requestId: "form-1", fields: [] }),
      getSnapshot: () => ({ fields: [] }),
      cancel: () => {},
      dispose: () => {},
    } as never,
    transport: {
      read: async () => ({
        protocol: "1.0",
        id: "conversation-a",
        title: "Chat",
        ...(formFill ? { mode: "form-fill" as const } : {}),
        messages: [],
      }),
    } as never,
  });
  await client.ready;
  const record = commits(client);
  render(
    <Profiler id="chat" onRender={record.onRender}>
      <WaypointChat client={client} />
    </Profiler>,
  );
  await screen.findByRole("button", { name: "Attach files" });
  await pick(document.querySelector<HTMLInputElement>('input[type="file"]')!);
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  formFill = true;
  await act(async () => {
    await client.refresh();
  });
  await waitFor(() => expect(screen.getByText(/takes a form/)).toBeTruthy());
  const from = record.seen.findIndex((each) => each.mode === "form-fill");
  expect(from).toBeGreaterThan(-1);
  for (const each of record.seen.slice(from)) {
    expect(each.sendDisabled).toBe(true);
    expect(each.listed).toEqual([]);
  }
  expect(sent).toHaveLength(0);
  client.dispose();
});

it("never carries a send of files alone into another conversation", async () => {
  const { client, sent } = allowedHost();
  await client.ready;
  const record = commits(client);
  render(
    <Profiler id="chat" onRender={record.onRender}>
      <WaypointChat client={client} />
    </Profiler>,
  );
  await screen.findByRole("button", { name: "Attach files" });
  await pick(document.querySelector<HTMLInputElement>('input[type="file"]')!);
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  await act(async () => {
    await client.switchConversation("conversation-b");
  });
  const from = record.seen.findIndex(
    (each) => each.conversationId === "conversation-b",
  );
  expect(from).toBeGreaterThan(-1);
  for (const each of record.seen.slice(from)) {
    expect(each.sendDisabled).toBe(true);
    expect(each.listed).toEqual([]);
  }
  expect(sent).toHaveLength(0);
  client.dispose();
});

it("shows the restored-files block at once in the conversation switched to", async () => {
  const values = new Map<string, string>([
    [
      JSON.stringify(["waypoint", "account-a", "conversation-b"]),
      JSON.stringify({
        revision: 1,
        draft: "Report",
        pending: [],
        draftAttachmentSources: ["withdrawn"],
        restored: [
          { id: "withdrawn", content: "Report", files: ["report.txt"] },
        ],
      }),
    ],
  ]);
  const client = createWaypointClient({
    ...config(),
    attachments: port(),
    storage: {
      get: (key) => values.get(key) ?? null,
      set: (key, value) => {
        values.set(key, value);
      },
      remove: (key) => {
        values.delete(key);
      },
    },
  });
  await client.ready;
  const record = commits(client);
  render(
    <Profiler id="chat" onRender={record.onRender}>
      <WaypointChat client={client} />
    </Profiler>,
  );
  await screen.findByRole("button", { name: "Attach files" });
  await pick(
    document.querySelector<HTMLInputElement>('input[type="file"]')!,
    "picked.txt",
  );
  await act(async () => {
    await client.switchConversation("conversation-b");
  });
  await waitFor(() =>
    expect(screen.getByText(/Pick the files again/)).toBeTruthy(),
  );
  const inB = record.seen.filter(
    (each) => each.conversationId === "conversation-b",
  );
  for (const each of inB) expect(each.listed).toEqual([]);
  const from = inB.findIndex((each) => each.restoredDraft);
  expect(from).toBeGreaterThan(-1);
  for (const each of inB.slice(from)) {
    expect(each.restoredBlock).toBe(true);
    expect(each.sendDisabled).toBe(true);
  }
  client.dispose();
});

it("keeps the files and draft when middleware vetoes a send of files alone", async () => {
  const { client, sent } = allowedHost({
    beforeSend: async () => false as const,
  });
  await client.ready;
  const { input } = await chatWith(client);
  await pick(input);
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  await act(async () => {
    fireEvent.click(sendButton());
  });
  await waitFor(() => expect(client.getSnapshot().sending).toBe(false));
  expect(sent).toHaveLength(0);
  expect(listedFiles()).toHaveLength(1);
  expect(messageField().value).toBe("");
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  client.dispose();
});

for (const pending of [false, true])
  it(`replacing a client drops its ${pending ? "pending" : "finished"} attachment read`, async () => {
    await import("../../src/react/composer-attachments");
    const first = createWaypointClient({ ...config(), attachments: port() });
    const second = createWaypointClient({
      ...config(),
      accountId: "another-account",
      attachments: port(),
    });
    await Promise.all([first.ready, second.ready]);
    let end = () => {};
    try {
      const view = render(<WaypointChat client={first} />);
      await screen.findByRole("button", { name: "Attach files" });
      if (pending) end = holdReads();
      const input =
        view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
      fireEvent.change(input, {
        target: { files: [file("earlier.txt", "Earlier bytes")] },
      });
      if (!pending) await screen.findByText("earlier.txt");
      else expect(view.container.textContent).toContain("Reading");
      view.rerender(<WaypointChat client={second} />);
      await act(async () => end());
      expect(screen.queryByText("earlier.txt")).toBeNull();
      expect(view.container.textContent).not.toContain("Earlier bytes");
      expect(view.container.textContent).not.toContain("Reading");
      const composer = screen.getByRole("textbox", { name: "Message" });
      fireEvent.change(composer, { target: { value: "Current message" } });
      const send = vi.spyOn(second, "send").mockResolvedValue(false);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(send).toHaveBeenCalledWith([]);
    } finally {
      end();
      first.dispose();
      second.dispose();
    }
  });
