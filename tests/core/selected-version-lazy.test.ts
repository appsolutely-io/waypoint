import { afterEach, expect, it, vi } from "vitest";
import type { WaypointClient } from "../../src/core/client";
import { deferred } from "../support/reply-version";

let client: WaypointClient | undefined;
let release: (() => void) | undefined;
afterEach(() => {
  release?.();
  client?.dispose();
  client = undefined;
  release = undefined;
  vi.doUnmock("../../src/core/version-display");
  vi.doUnmock("../../src/core/on-demand");
  vi.resetModules();
});

it("pending display loading leaves live frames synchronous and selection unestablished", async () => {
  vi.resetModules();
  const gate = deferred<void>();
  release = () => gate.resolve();
  let loads = 0;
  vi.doMock("../../src/core/version-display", async (original) => {
    loads++;
    await gate.promise;
    return original();
  });
  const { harness } = await import("../support/reply-version");
  const h = await harness();
  client = h.client;
  expect(loads).toBe(0);
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  const selecting = client.selectVersion("a", 1);
  await vi.waitFor(() => expect(loads).toBe(1));
  h.frame({ type: "text.delta", text: "Still live" });
  expect(h.shown().content).toBe("Still live");
  expect(h.select).not.toHaveBeenCalled();
  gate.resolve();
  await selecting;
  expect(h.shown().content).toBe("History 1");
});

it("failed display loading reports through the action boundary without adopting history", async () => {
  vi.resetModules();
  vi.doMock("../../src/core/version-display", () => {
    throw new Error("Display unavailable");
  });
  const { harness } = await import("../support/reply-version");
  const h = await harness();
  client = h.client;
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  await client.selectVersion("a", 1);
  expect(client.getSnapshot().problem).toMatchObject({
    code: "retryable",
    id: "on-demand-load",
  });
  expect(h.select).not.toHaveBeenCalled();
  h.frame({ type: "text.delta", text: "Live" });
  expect(h.shown().content).toBe("Live");
});

it.each([undefined, 2, 3])(
  "regenerate rechecks a live start after asynchronous preparation (version %s)",
  async (versionIndex) => {
    vi.resetModules();
    const gate = deferred<void>();
    release = () => gate.resolve();
    let preparing = false;
    vi.doMock("../../src/core/on-demand", async (original) => {
      const module =
        await original<typeof import("../../src/core/on-demand")>();
      return {
        ...module,
        createOnDemand(context: Parameters<typeof module.createOnDemand>[0]) {
          const actions = module.createOnDemand(context);
          return {
            ...actions,
            async recover(...args: Parameters<typeof actions.recover>) {
              preparing = true;
              await gate.promise;
              return actions.recover(...args);
            },
          };
        },
      };
    });
    const { harness } = await import("../support/reply-version");
    const h = await harness();
    client = h.client;
    const replies = vi.fn();
    client.on((event) => {
      if (event.type === "reply") replies();
    });
    const recovery = client.regenerate("a");
    await vi.waitFor(() => expect(preparing).toBe(true));
    h.frame({
      type: "message.start",
      role: "assistant",
      ...(versionIndex !== undefined && { versionIndex }),
    });
    gate.resolve();
    expect(await recovery).toBeUndefined();
    expect(replies).not.toHaveBeenCalled();
    expect(h.regenerate).not.toHaveBeenCalled();
    await client.regenerate("a");
    expect(h.regenerate).toHaveBeenCalledTimes(1);
  },
);

it("a successful display load clears its earlier load problem", async () => {
  vi.resetModules();
  vi.doMock("../../src/core/version-display", () => {
    throw new Error("Display unavailable");
  });
  const { harness } = await import("../support/reply-version");
  const h = await harness();
  client = h.client;
  await client.selectVersion("a", 1);
  expect(client.getSnapshot().problem).toEqual({
    code: "retryable",
    id: "on-demand-load",
  });
  const problem = client.getSnapshot().problem;
  h.setConversation({
    ...client.getSnapshot().conversation!,
    replyStatus: "failed",
    replyFailure: {
      id: "episode",
      recovery: { kind: "regenerate", messageId: "a" },
    },
  });
  expect(await client.refresh()).toMatchObject({ kind: "loaded" });
  expect(client.getSnapshot().replyFailures).toMatchObject([
    { active: true, failure: { id: "episode" } },
  ]);
  expect(client.getSnapshot().problem).toBe(problem);
  vi.doMock("../../src/core/version-display", () =>
    vi.importActual("../../src/core/version-display"),
  );
  await client.selectVersion("a", 1);
  expect(h.select).toHaveBeenCalledTimes(1);
  expect(h.shown().content).toBe("History 1");
  expect(client.getSnapshot().problem).toBeNull();
});

it("recovery rechecks the selected version after its asynchronous action preparation", async () => {
  vi.resetModules();
  const gate = deferred<void>();
  release = () => gate.resolve();
  let preparing = false;
  vi.doMock("../../src/core/on-demand", async (original) => {
    const module = await original<typeof import("../../src/core/on-demand")>();
    return {
      ...module,
      createOnDemand(context: Parameters<typeof module.createOnDemand>[0]) {
        const actions = module.createOnDemand(context);
        return {
          ...actions,
          async recover(...args: Parameters<typeof actions.recover>) {
            preparing = true;
            await gate.promise;
            return actions.recover(...args);
          },
        };
      },
    };
  });
  const { harness, writer } = await import("../support/reply-version");
  const h = await harness({ ...writer, versionIndex: 3 });
  client = h.client;
  h.frame({ type: "message.start", role: "assistant", versionIndex: 3 });
  await client.selectVersion("a", 1);
  const recovery = client.regenerate("a");
  await vi.waitFor(() => expect(preparing).toBe(true));
  await client.selectVersion("a", 2);
  gate.resolve();
  await recovery;
  expect(h.regenerate).not.toHaveBeenCalled();
  await client.regenerate("a");
  expect(h.regenerate).toHaveBeenCalledTimes(1);
});
