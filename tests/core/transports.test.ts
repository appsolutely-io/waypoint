import { it, expect, vi } from "vitest";
import { createWaypointClient } from "../../src/core/client";
import { config } from "../support/client";
import type { Conversation } from "../../src/protocol/generated";
import {
  decodeFrames,
  createHttpTransport,
  createSignalTransport,
} from "../../src/core/transports";
import type { TransportEvent } from "../../src/core/client";
async function* chunks(values: string[]) {
  for (const value of values) yield value;
}
it("decodes SSE multiline/CRLF/chunk boundaries and NDJSON last line", async () => {
  const frame = {
    protocol: "1.0",
    type: "text.delta",
    messageId: "a",
    sequence: 1,
    text: "你好",
  };
  for (const format of ["sse", "ndjson"] as const) {
    const raw =
      format === "sse"
        ? `data: ${JSON.stringify(frame)}\r\n\r\n`
        : JSON.stringify(frame);
    const output = [];
    for await (const value of decodeFrames(
      chunks([raw.slice(0, 14), raw.slice(14)]),
      format,
    ))
      output.push(value);
    expect(output).toEqual([frame]);
  }
});
it.each(["sse", "ndjson"] as const)(
  "drops malformed step envelopes while decoding %s",
  async (format) => {
    const values = [
      { type: "step", sequence: 1, messageId: "a" },
      { type: "step", protocol: "1.2", sequence: -1, messageId: "a" },
      { type: "step", protocol: "1.2", sequence: 1, messageId: "", step: null },
      {
        type: "step",
        protocol: "1.2",
        sequence: 2,
        messageId: "a",
        step: { id: "s", status: "done" },
      },
    ];
    const raw = values
      .map((v) =>
        format === "sse"
          ? `data: ${JSON.stringify(v)}\n\n`
          : `${JSON.stringify(v)}\n`,
      )
      .join("");
    const result = [];
    for await (const frame of decodeFrames(chunks([raw]), format))
      result.push(frame);
    expect(result).toEqual([values.at(-1)]);
    const events: TransportEvent[] = [];
    let push!: (chunk: string) => void;
    const transport = createHttpTransport(
      async () => ({ status: 200, body: {} }),
      {
        subscribe: (_path, onChunk) => {
          push = onChunk;
          return () => {};
        },
      },
      format,
    );
    const unsubscribe = transport.subscribe("conversation-a", (event) =>
      events.push(event),
    );
    try {
      push(raw);
      expect(events).toEqual([{ type: "frame", frame: values.at(-1) }]);
    } finally {
      unsubscribe();
    }
    await expect(async () => {
      for await (const frame of decodeFrames(
        chunks([format === "sse" ? "data: {\n\n" : "{\n"]),
        format,
      ))
        void frame;
    }).rejects.toThrow();
  },
);

const ordinaryEnvelopes: { name: string; value: unknown; valid: boolean }[] = [
  {
    name: "zero sequence",
    value: { protocol: "1.2", type: "text.delta", sequence: 0 },
    valid: true,
  },
  {
    name: "positive sequence",
    value: { protocol: "1.2", type: "text.delta", sequence: 1 },
    valid: true,
  },
  {
    name: "unknown type and extra fields",
    value: { protocol: "future", type: "extension", sequence: 2, extra: true },
    valid: true,
  },
  {
    name: "empty strings",
    value: { protocol: "", type: "", sequence: 0 },
    valid: true,
  },
  { name: "null", value: null, valid: false },
  { name: "array", value: [], valid: false },
  { name: "number", value: 1, valid: false },
  { name: "string", value: "frame", valid: false },
  { name: "boolean", value: true, valid: false },
  { name: "empty object", value: {}, valid: false },
  {
    name: "missing protocol",
    value: { type: "text.delta", sequence: 1 },
    valid: false,
  },
  {
    name: "missing type",
    value: { protocol: "1.2", sequence: 1 },
    valid: false,
  },
  {
    name: "missing sequence",
    value: { protocol: "1.2", type: "text.delta" },
    valid: false,
  },
  {
    name: "numeric protocol",
    value: { protocol: 1.2, type: "text.delta", sequence: 1 },
    valid: false,
  },
  {
    name: "null protocol",
    value: { protocol: null, type: "text.delta", sequence: 1 },
    valid: false,
  },
  {
    name: "numeric type",
    value: { protocol: "1.2", type: 1, sequence: 1 },
    valid: false,
  },
  {
    name: "null type",
    value: { protocol: "1.2", type: null, sequence: 1 },
    valid: false,
  },
  {
    name: "negative sequence",
    value: { protocol: "1.2", type: "text.delta", sequence: -1 },
    valid: false,
  },
  {
    name: "fractional sequence",
    value: { protocol: "1.2", type: "text.delta", sequence: 1.5 },
    valid: false,
  },
  {
    name: "string sequence",
    value: { protocol: "1.2", type: "text.delta", sequence: "1" },
    valid: false,
  },
  {
    name: "null sequence",
    value: { protocol: "1.2", type: "text.delta", sequence: null },
    valid: false,
  },
  {
    name: "boolean sequence",
    value: { protocol: "1.2", type: "text.delta", sequence: true },
    valid: false,
  },
];

for (const format of ["sse", "ndjson"] as const) {
  it.each(ordinaryEnvelopes)(
    `${format} validates $name identically at both entry points`,
    async ({ value, valid }) => {
      const json = JSON.stringify(value);
      const raw = format === "sse" ? `data: ${json}\n\n` : `${json}\n`;
      const decoded: unknown[] = [];
      const decode = async (): Promise<void> => {
        for await (const frame of decodeFrames(chunks([raw]), format))
          decoded.push(frame);
      };
      const events: TransportEvent[] = [];
      let push!: (chunk: string) => void;
      const transport = createHttpTransport(
        async () => ({ status: 200, body: {} }),
        {
          subscribe: (_path, onChunk) => {
            push = onChunk;
            return () => {};
          },
        },
        format,
      );
      const unsubscribe = transport.subscribe("conversation-a", (event) =>
        events.push(event),
      );
      try {
        push(raw);
        expect
          .soft(events)
          .toEqual(
            valid
              ? [{ type: "frame", frame: value }]
              : [{ type: "status", status: "unavailable" }],
          );
        if (valid) await expect(decode()).resolves.toBeUndefined();
        else await expect(decode()).rejects.toThrow("Invalid frame");
        expect(decoded).toEqual(valid ? [value] : []);
      } finally {
        unsubscribe();
      }
    },
  );
}

it.each(["sse", "ndjson"] as const)(
  "rejects malformed ordinary envelopes while decoding %s",
  async (format) => {
    for (const value of [
      null,
      [],
      1,
      { type: "text.delta", sequence: 1 },
      { type: "text.delta", protocol: "1.2", sequence: 1.5 },
      { protocol: "1.2", sequence: 1 },
    ]) {
      const json = JSON.stringify(value);
      await expect(async () => {
        for await (const frame of decodeFrames(
          chunks([format === "sse" ? `data: ${json}\n\n` : `${json}\n`]),
          format,
        ))
          void frame;
      }).rejects.toThrow("Invalid frame");
    }
  },
);

it("signal reads restore host steps and a fresh client reloads them without answering", async () => {
  let push!: (chunk: string) => void;
  let conversation: Conversation = {
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [],
  };
  const requests: string[] = [];
  const transport = createSignalTransport(
    async (url) => {
      requests.push(url);
      return {
        status: 200,
        body:
          url === "/negotiate"
            ? { protocol: "1.2", capabilities: [] }
            : conversation,
      };
    },
    {
      subscribe: (_url, chunk) => {
        push = chunk;
        return () => {};
      },
    },
  );
  const client = createWaypointClient(config({ transport }));
  await client.ready;
  conversation = {
    ...conversation,
    messages: [
      {
        id: "a",
        role: "assistant",
        content: "Answer",
        blocks: [],
        createdAt: 0,
        steps: [{ id: "s", status: "done", label: "Read orders" }],
      },
    ],
  };
  push(
    '{"type":"step","messageId":"a","step":{"id":"untrusted","status":"failed"}}\n',
  );
  await vi.waitFor(() =>
    expect(client.getSnapshot().toolSteps).toEqual(
      conversation.messages[0]!.steps,
    ),
  );
  expect(client.getSnapshot().problem).toBeNull();
  expect(
    requests.every(
      (url) => url === "/negotiate" || url === "/conversations/conversation-a",
    ),
  ).toBe(true);
  client.dispose();
  const reloaded = createWaypointClient(config({ transport }));
  await reloaded.ready;
  expect(reloaded.getSnapshot().toolSteps).toEqual(
    conversation.messages[0]!.steps,
  );
  expect(reloaded.getSnapshot().problem).toBeNull();
  reloaded.dispose();
});

it("a signal transport turns every line into an invalidate hint, never a frame", () => {
  const events: TransportEvent[] = [];
  let push!: (chunk: string) => void;
  const transport = createSignalTransport(
    async () => ({ status: 200, body: {} }),
    {
      subscribe: (_path, onChunk) => {
        push = onChunk;
        return () => {};
      },
    },
  );
  transport.subscribe("conversation-a", (event) => events.push(event));
  push(
    '{"protocol":"1.0","sequence":1,"type":"message.start","messageId":"m","role":"assistant"}\nchanged\n\n',
  );
  expect(events).toEqual([{ type: "invalidate" }, { type: "invalidate" }]);
});
