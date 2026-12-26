import { afterEach, expect, it, vi } from "vitest";
import type { WaypointClient } from "../../src/core/client";
import { config, flush } from "../support/client";

const clients: WaypointClient[] = [];
afterEach(() => {
  for (const client of clients) client.dispose();
  clients.length = 0;
  vi.doUnmock("../../src/core/flows");
  vi.resetModules();
});

it("two clients await the same complete action module evaluation", async () => {
  vi.resetModules();
  let entered!: () => void;
  const evaluating = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.doMock("../../src/core/flows", async (original) => {
    entered();
    await held;
    return original();
  });
  const { createWaypointClient } = await import("../../src/core/client");
  const run = vi.fn(async () => ({ conversationId: "conversation-a" }));
  for (let index = 0; index < 2; index++)
    clients.push(
      createWaypointClient(
        config({ flowSource: { list: () => [], setFavourite: () => {}, run } }),
      ),
    );
  await Promise.all(clients.map((client) => client.ready));
  const first = clients[0]!.runFlow("flow-a", {});
  const firstOutcome = first.then(
    () => undefined,
    (error: unknown) => error,
  );
  let secondOutcome: Promise<unknown> | undefined;
  let outcomes: unknown[] = [];
  try {
    await evaluating;
    secondOutcome = clients[1]!.runFlow("flow-a", {}).then(
      () => undefined,
      (error: unknown) => error,
    );
    await flush();
    expect(run).not.toHaveBeenCalled();
  } finally {
    release();
    outcomes = await Promise.all([firstOutcome, secondOutcome]);
  }
  expect(outcomes).toEqual([undefined, undefined]);
  expect(run).toHaveBeenCalledTimes(2);
});
