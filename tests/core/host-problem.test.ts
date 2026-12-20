import { expect, it, vi } from "vitest";
import {
  asProblem,
  readProblem,
  createWaypointClient,
} from "../../src/core/client";
import type { TransportEvent } from "../../src/core/client";
import { config, flush } from "../support/client";

it("an incoming host id cannot replace the local problem id", () => {
  const host = { code: "availability", qualifier: "temporary" };
  const problem = asProblem(
    { code: "refused", id: "host-id", host },
    "local-id",
  );
  expect(problem).toEqual({ code: "refused", id: "local-id", host });
  expect(problem).toHaveProperty("host", host);
  expect(Reflect.get(problem, "host")).not.toBe(host);
  host.qualifier = "permanent";
  expect(problem).toHaveProperty("host.qualifier", "temporary");
});

it("read failures keep host detail with existing behavioral codes", () => {
  expect(
    readProblem(
      { code: "refused", host: { code: "availability" } },
      "conversation-read",
    ),
  ).toEqual({
    code: "unavailable",
    id: "conversation-read",
    host: { code: "availability" },
  });
  expect(
    readProblem(
      { code: "rate-limited", retryAfter: 7, host: null },
      "conversation-read",
    ),
  ).toEqual({
    code: "rate-limited",
    id: "conversation-read",
    retryAfter: 7,
    host: null,
  });
});

it.each([
  undefined,
  null,
  {},
  { code: 5 },
  { code: "" },
  { code: "x".repeat(129) },
  { code: "availability", qualifier: 5 },
  { code: "availability", qualifier: "" },
  { code: "availability", qualifier: "x".repeat(129) },
])(
  "malformed host detail is absent without changing the behavioral code (%j)",
  (host) => {
    const result = asProblem({ code: "refused", host }, "local-id");
    expect(result).toEqual({
      code: "refused",
      id: "local-id",
      ...(host === null ? { host: null } : {}),
    });
  },
);

it("legacy problems without host detail keep their actions and error placement", () => {
  expect(
    asProblem(
      { code: "refused", confirmation: { reason: "used" } },
      "local-id",
    ),
  ).toEqual({
    code: "refused",
    id: "local-id",
    confirmation: { reason: "used" },
  });
  expect(asProblem(new Error("untrusted text"), "local-id")).toEqual({
    code: "in-doubt",
    id: "local-id",
  });
});

it("stream problem frames preserve host ids except pending-message collisions", async () => {
  const base = config();
  let listener!: (event: TransportEvent) => void;
  let finish!: (value: { id: string }) => void;
  const send = vi.fn(
    () =>
      new Promise<{ id: string }>((resolve) => {
        finish = resolve;
      }),
  );
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send,
      subscribe: (_id, receive) => {
        listener = receive;
        return () => {};
      },
    },
  });
  await client.ready;
  await client.setDraft("Pending message");
  const sending = client.send();
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  const id = client.getSnapshot().pending[0]!.id;
  listener({
    type: "frame",
    frame: {
      protocol: "1.0",
      sequence: 1,
      type: "problem",
      problem: { code: "refused", id, host: { code: "availability" } },
    },
  });
  const remapped = client.getSnapshot().problem!;
  expect(remapped.id).not.toBe(id);
  expect(remapped).toHaveProperty("host.code", "availability");
  for (const hostId of ["host-plan", "settled-message"]) {
    listener({
      type: "frame",
      frame: {
        protocol: "1.0",
        sequence: hostId === "host-plan" ? 2 : 3,
        type: "problem",
        problem: { code: "plan-changed", id: hostId },
      },
    });
    expect(client.getSnapshot().problem?.id).toBe(hostId);
  }
  finish({ id: "accepted" });
  await sending;
  expect(client.getSnapshot().problem).toBeNull();
  client.report(remapped);
  expect(client.getSnapshot().problem?.id).toBe(remapped.id);
  client.dispose();
});

it("a stream problem naming a failed send stays on that send", async () => {
  const base = config();
  let listener!: (event: TransportEvent) => void;
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async () => {
        throw { code: "refused" };
      },
      subscribe: (_id, receive) => {
        listener = receive;
        return () => {};
      },
    },
  });
  await client.ready;
  await client.setDraft("Refused message");
  await client.send();
  // The row's own refusal settles after the send resolves.
  await flush();
  const row = client.getSnapshot().pending[0]!;
  listener({
    type: "frame",
    frame: {
      protocol: "1.0",
      sequence: 1,
      type: "problem",
      problem: { code: "retryable", id: row.id },
    },
  });
  expect(client.getSnapshot().problem).toEqual({
    code: "retryable",
    id: row.id,
  });
  expect(client.getSnapshot().pending[0]!.failure).toEqual(row.failure);
  client.dispose();
});

it("a host's own detail survives the refusal a client-only code becomes", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async () => {
        throw { code: "attachments-lost", host: { code: "availability" } };
      },
    },
  });
  await client.ready;
  await client.setDraft("Refused message");
  await client.send();
  // The row's own refusal settles after the send resolves.
  await flush();
  const failure = client.getSnapshot().pending[0]?.failure;
  expect(failure?.code).toBe("refused");
  expect(failure?.host).toEqual({ code: "availability" });
  client.dispose();
});

it("keeps a refused send's local identity and detaches the incoming host detail", async () => {
  const base = config();
  const host = { code: "availability", qualifier: "temporary" };
  const send = vi.fn(async () => {
    throw { code: "refused", id: "remote-request", host };
  });
  const client = createWaypointClient({
    ...base,
    transport: { ...base.transport, send },
  });
  try {
    await client.ready;
    await client.setDraft("Refused message");
    await client.send();
    await vi.waitFor(() =>
      expect(client.getSnapshot().pending[0]?.failure?.code).toBe("refused"),
    );
    const id = client.getSnapshot().pending[0]!.id;
    expect(id).not.toBe("remote-request");
    expect(send.mock.calls).toHaveLength(1);
    const expected = {
      code: "refused",
      id,
      host: { code: "availability", qualifier: "temporary" },
    };
    expect(client.getSnapshot().problem).toEqual(expected);
    expect(client.getSnapshot().pending[0]?.failure).toEqual(expected);
    host.code = "changed";
    host.qualifier = "permanent";
    expect(client.getSnapshot().problem).toEqual(expected);
    expect(client.getSnapshot().pending[0]?.failure).toEqual(expected);
  } finally {
    client.dispose();
  }
});

const runtimeDetails: { name: string; host: unknown; expected: unknown }[] = [
  {
    name: "128 Unicode code characters",
    host: { code: "😀".repeat(128) },
    expected: { code: "😀".repeat(128) },
  },
  {
    name: "129 Unicode code characters",
    host: { code: "😀".repeat(129) },
    expected: undefined,
  },
  {
    name: "128 Unicode qualifier characters",
    host: { code: "availability", qualifier: "😀".repeat(128) },
    expected: { code: "availability", qualifier: "😀".repeat(128) },
  },
  {
    name: "129 Unicode qualifier characters",
    host: { code: "availability", qualifier: "😀".repeat(129) },
    expected: undefined,
  },
  { name: "empty code", host: { code: "" }, expected: undefined },
  {
    name: "empty qualifier",
    host: { code: "availability", qualifier: "" },
    expected: undefined,
  },
  { name: "null code", host: { code: null }, expected: undefined },
  {
    name: "null qualifier",
    host: { code: "availability", qualifier: null },
    expected: undefined,
  },
  {
    name: "numeric qualifier",
    host: { code: "availability", qualifier: 4 },
    expected: undefined,
  },
  { name: "null detail", host: null, expected: null },
];
for (const source of ["send", "read", "stream"] as const)
  it.each(runtimeDetails)(
    `normalizes host detail from a real ${source} ($name)`,
    async ({ host, expected }) => {
      const base = config();
      let failRead = false;
      let listener!: (event: TransportEvent) => void;
      const error = { code: "refused", id: "remote-request", host };
      const client = createWaypointClient({
        ...base,
        transport: {
          ...base.transport,
          send: async () => {
            throw error;
          },
          read: async (id) => {
            if (failRead) throw error;
            return base.transport.read(id);
          },
          subscribe: (_id, receive) => {
            listener = receive;
            return () => {};
          },
        },
      });
      try {
        await client.ready;
        let id = "remote-request";
        if (source === "send") {
          await client.setDraft("Refused message");
          await client.send();
          await vi.waitFor(() =>
            expect(client.getSnapshot().pending[0]?.failure).toBeTruthy(),
          );
          id = client.getSnapshot().pending[0]!.id;
        } else if (source === "read") {
          failRead = true;
          await client.refresh();
          id = "conversation-read";
        } else {
          listener({
            type: "frame",
            frame: {
              protocol: "1.0",
              sequence: 1,
              type: "problem",
              problem: error,
            } as Extract<TransportEvent, { type: "frame" }>["frame"],
          });
        }
        const problem = {
          code: source === "read" ? "unavailable" : "refused",
          id,
          ...(expected !== undefined ? { host: expected } : {}),
        };
        expect(client.getSnapshot().problem).toEqual(problem);
        if (source === "send")
          expect(client.getSnapshot().pending[0]?.failure).toEqual(problem);
      } finally {
        client.dispose();
      }
    },
  );

for (const source of ["send", "read", "stream"] as const)
  it.each([0, -1, 1.5])(
    `normalizes retryAfter from a real ${source} (%s)`,
    async (retryAfter) => {
      const base = config();
      let failRead = false;
      let listener!: (event: TransportEvent) => void;
      const error = {
        code: "rate-limited" as const,
        id: "remote-wait",
        retryAfter,
      };
      const client = createWaypointClient({
        ...base,
        transport: {
          ...base.transport,
          send: async () => {
            throw error;
          },
          read: async (id) => {
            if (failRead) throw error;
            return base.transport.read(id);
          },
          subscribe: (_id, receive) => {
            listener = receive;
            return () => {};
          },
        },
      });
      try {
        await client.ready;
        let id = "remote-wait";
        if (source === "send") {
          await client.setDraft("Rate limited message");
          await client.send();
          await vi.waitFor(() =>
            expect(client.getSnapshot().pending[0]?.failure).toBeTruthy(),
          );
          id = client.getSnapshot().pending[0]!.id;
        } else if (source === "read") {
          failRead = true;
          await client.refresh();
          id = "conversation-read";
        } else
          listener({
            type: "frame",
            frame: {
              protocol: "1.0",
              sequence: 1,
              type: "problem",
              problem: error,
            },
          });
        expect(client.getSnapshot().problem).toEqual({
          code:
            source === "read" && retryAfter !== 0
              ? "unavailable"
              : "rate-limited",
          id,
          ...(retryAfter === 0 ? { retryAfter: 0 } : {}),
        });
      } finally {
        client.dispose();
      }
    },
  );
