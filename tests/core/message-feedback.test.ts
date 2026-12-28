// Feedback on a reply goes to the host's feedback port, once per rating
// while it is in flight; a failure is reported and changes nothing.
import { it, expect, vi } from "vitest";
import {
  createWaypointClient,
  type FeedbackInput,
} from "../../src/core/client";
import type { Message } from "../../src/protocol/generated";
import { config } from "../support/client";

const messages: Message[] = [
  { id: "u", role: "user", content: "Hi", blocks: [], createdAt: 0 },
  {
    id: "a",
    role: "assistant",
    content: "Hello",
    blocks: [],
    createdAt: 1,
    status: "completed",
  },
];

async function setup(
  send?: (input: FeedbackInput) => Promise<void>,
  shown: Message[] = messages,
) {
  const base = config();
  const client = createWaypointClient({
    ...base,
    ...(send && { feedback: { send } }),
    transport: {
      ...base.transport,
      read: async () => ({
        protocol: "1.0",
        id: "conversation-a",
        title: "Chat",
        messages: shown,
      }),
    },
  });
  await client.ready;
  return client;
}

it("rates separate versions independently while another version's request is pending", async () => {
  const shown = structuredClone(messages);
  shown[1] = { ...shown[1]!, versionIndex: 1 };
  const calls: FeedbackInput[] = [];
  const releases: (() => void)[] = [];
  const client = await setup(
    (input) =>
      new Promise<void>((resolve) => {
        calls.push(input);
        releases.push(resolve);
      }),
    shown,
  );
  try {
    const first = client.sendFeedback("a", "positive");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    shown[1] = { ...shown[1]!, versionIndex: 2 };
    await client.refresh();
    const second = client.sendFeedback("a", "positive");
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls.map((input) => input.versionIndex)).toEqual([1, 2]);
    releases.forEach((release) => release());
    expect(await first).toBe(true);
    expect(await second).toBe(true);
  } finally {
    releases.forEach((release) => release());
    client.dispose();
  }
});
it("does not send a rating to a version selected after the press", async () => {
  const shown = structuredClone(messages);
  shown[1] = { ...shown[1]!, versionIndex: 1 };
  const send = vi.fn(async () => {});
  const client = await setup(send, shown);
  const rating = client.sendFeedback("a", "positive");
  shown[1] = { ...shown[1]!, versionIndex: 2 };
  await client.refresh();
  expect(await rating).toBe(false);
  expect(send).not.toHaveBeenCalled();
  client.dispose();
});
it("releases feedback ownership after a synchronous failure and throwing problem publication", async () => {
  const send = vi.fn((_input: FeedbackInput): Promise<void> => {
    if (send.mock.calls.length === 1)
      throw { code: "unavailable", id: "feedback-failure" };
    return Promise.resolve();
  });
  const client = await setup(send);
  try {
    const error = new Error("feedback-subscriber");
    const off = client.subscribe(() => {
      if (client.getSnapshot().problem?.code === "unavailable") throw error;
    });
    await expect(client.sendFeedback("a", "positive")).resolves.toBe(false);
    off();
    await expect(client.sendFeedback("a", "positive")).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    client.dispose();
  }
});

it("sends a rating once, with one reply id while it is in flight", async () => {
  const calls: FeedbackInput[] = [];
  let release = () => {};
  const client = await setup(
    (input) =>
      new Promise<void>((resolve) => {
        calls.push(input);
        release = resolve;
      }),
  );
  expect(client.canSendFeedback()).toBe(true);
  const first = client.sendFeedback("a", "positive");
  const second = client.sendFeedback("a", "positive");
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  release();
  expect(await first).toBe(true);
  expect(await second).toBe(true);
  expect(calls).toEqual([
    {
      conversationId: "conversation-a",
      messageId: "a",
      clientReplyId: expect.any(String),
      rating: "positive",
    },
  ]);
  client.dispose();
});

it("refuses feedback on the user's own message", async () => {
  const calls: FeedbackInput[] = [];
  const client = await setup(async (input) => void calls.push(input));
  expect(await client.sendFeedback("u", "negative")).toBe(false);
  expect(calls).toEqual([]);
  expect(client.getSnapshot().problem).toEqual({
    code: "refused",
    id: "message-feedback",
  });
  client.dispose();
});

it("reports a failed send and says it was not sent", async () => {
  const client = await setup(async () => {
    throw { code: "unavailable", id: "feedback" };
  });
  expect(await client.sendFeedback("a", "negative")).toBe(false);
  expect(client.getSnapshot().problem?.code).toBe("unavailable");
  client.dispose();
});

it("offers no feedback without a port, and says whether versions can change", async () => {
  const client = await setup();
  expect(client.canSendFeedback()).toBe(false);
  expect(await client.sendFeedback("a", "positive")).toBe(false);
  expect(client.canChangeVersions()).toBe(false);
  client.dispose();
});

const reply = (status?: Message["status"]): Message => ({
  id: "r",
  role: "assistant",
  content: "Partly",
  blocks: [],
  createdAt: 2,
  ...(status && { status }),
});

it.each(["failed", "unavailable"] as const)(
  "refuses feedback on a reply the host ended as %s",
  async (status) => {
    const calls: FeedbackInput[] = [];
    const client = await setup(
      async (input) => void calls.push(input),
      [...messages, reply(status)],
    );
    expect(await client.sendFeedback("r", "negative")).toBe(false);
    expect(calls).toEqual([]);
    expect(client.getSnapshot().problem).toEqual({
      code: "refused",
      id: "message-feedback",
    });
    client.dispose();
  },
);

it.each([
  ["a reply the user stopped", "stopped"],
  ["a reply without a status", undefined],
] as const)("rates %s", async (_name, status) => {
  const calls: FeedbackInput[] = [];
  const client = await setup(
    async (input) => void calls.push(input),
    [...messages, reply(status)],
  );
  expect(await client.sendFeedback("r", "positive")).toBe(true);
  expect(calls.map((input) => input.messageId)).toEqual(["r"]);
  expect(client.getSnapshot().problem).toBeNull();
  client.dispose();
});

it("refuses feedback on a reply still being written", async () => {
  const calls: FeedbackInput[] = [];
  const client = await setup(
    async (input) => void calls.push(input),
    [...messages, reply("writing")],
  );
  expect(await client.sendFeedback("r", "positive")).toBe(false);
  expect(calls).toEqual([]);
  expect(client.getSnapshot().problem).toEqual({
    code: "refused",
    id: "message-feedback",
  });
  client.dispose();
});

it.each(["n", "missing"])(
  "refuses feedback on a notice or an unknown message (%s)",
  async (id) => {
    const calls: FeedbackInput[] = [];
    const client = await setup(
      async (input) => void calls.push(input),
      [
        ...messages,
        {
          id: "n",
          role: "notice",
          content: "Reviewing",
          blocks: [],
          createdAt: 2,
          status: "completed",
        },
      ],
    );
    expect(await client.sendFeedback(id, "positive")).toBe(false);
    expect(calls).toEqual([]);
    expect(client.getSnapshot().problem).toEqual({
      code: "refused",
      id: "message-feedback",
    });
    client.dispose();
  },
);

it("reports a failed send under the reply id it was sent with", async () => {
  const calls: FeedbackInput[] = [];
  const client = await setup(async (input) => {
    calls.push(input);
    throw { code: "unavailable", id: "feedback" };
  });
  expect(await client.sendFeedback("a", "negative")).toBe(false);
  expect(client.getSnapshot().problem).toEqual({
    code: "unavailable",
    id: calls[0]!.clientReplyId,
  });
  client.dispose();
});

it("sends a settled rating again as a new request, and another rating as its own", async () => {
  const calls: FeedbackInput[] = [];
  const pending: Array<() => void> = [];
  const client = await setup(
    (input) =>
      new Promise<void>((resolve) => {
        calls.push(input);
        pending.push(resolve);
      }),
  );
  const first = client.sendFeedback("a", "positive");
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  pending[0]!();
  expect(await first).toBe(true);
  const again = client.sendFeedback("a", "positive");
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  const other = client.sendFeedback("a", "negative");
  await vi.waitFor(() => expect(calls).toHaveLength(3));
  pending[1]!();
  pending[2]!();
  expect(await again).toBe(true);
  expect(await other).toBe(true);
  expect(calls.map((input) => input.rating)).toEqual([
    "positive",
    "positive",
    "negative",
  ]);
  expect(new Set(calls.map((input) => input.clientReplyId)).size).toBe(3);
  client.dispose();
});
