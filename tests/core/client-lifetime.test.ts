import { expect, it, vi } from "vitest";
import { createWaypointClient } from "../../src/index";
import { config } from "../support/client";

it("factory-signal", async () => {
  const client = createWaypointClient(config());
  try {
    const signal = client.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);
    await client.ready;
    expect(client.signal).toBe(signal);
  } finally {
    client.dispose();
  }
});
it("client-signal-standard", () => {
  const client = createWaypointClient(config());
  try {
    const signal: AbortSignal | undefined = client.signal;
    expect(signal?.reason).toBeUndefined();
    expect(() => signal?.throwIfAborted()).not.toThrow();
    const abort = vi.fn();
    signal?.addEventListener("abort", abort);
    client.dispose();
    expect(abort).toHaveBeenCalledOnce();
  } finally {
    client.dispose();
  }
});
it("dispose-signal", async () => {
  const base = config();
  const cleanup = vi.fn(() => client.signal?.aborted);
  const client = createWaypointClient({
    ...base,
    transport: { ...base.transport, subscribe: () => cleanup },
  });
  await client.ready;
  const signal = client.signal;
  const abort = vi.fn();
  signal?.addEventListener("abort", abort);
  client.dispose();
  expect(signal?.aborted).toBe(true);
  const reason: unknown = signal?.reason;
  expect(reason).toBeInstanceOf(DOMException);
  expect(reason).toMatchObject({ name: "AbortError" });
  expect(() => signal?.throwIfAborted()).toThrow(reason as Error);
  client.dispose();
  expect(signal?.reason).toBe(reason);
  expect(abort).toHaveBeenCalledOnce();
  expect(cleanup).toHaveReturnedWith(true);
});
it("signal-survives-actions", async () => {
  const client = createWaypointClient(config());
  try {
    const signal = client.signal;
    await client.ready;
    await client.switchConversation("another");
    await client.refresh();
    await client.retry("missing");
    expect(client.signal).toBe(signal);
    expect(signal?.aborted).toBe(false);
  } finally {
    client.dispose();
  }
});
it("signal-platform-types", async () => {
  expect("document" in globalThis).toBe(false);
  const client = createWaypointClient(config());
  try {
    await client.ready;
    const signal: AbortSignal | undefined = client.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(() => signal?.throwIfAborted()).not.toThrow();
  } finally {
    client.dispose();
  }
});
