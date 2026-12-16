import { it, expect, vi } from "vitest";
import {
  createWaypointClient,
  type FlowSummary,
  type FlowTab,
} from "../../src/core/client";
import { config } from "../support/client";
it("releases flow loading when its initial publication throws", async () => {
  const list = vi.fn(() => []);
  const client = createWaypointClient({
    ...config(),
    flowSource: {
      list,
      setFavourite: () => {},
      run: () => ({ conversationId: "conversation-a" }),
    },
  });
  try {
    await client.ready;
    const error = new Error("flow-subscriber");
    const off = client.subscribe(() => {
      if (client.getSnapshot().flowsLoad === "loading") throw error;
    });
    await expect(async () => client.loadFlows()).rejects.toBe(error);
    off();
    expect(client.getSnapshot().flowsLoad).toBe("failed");
    expect(list).not.toHaveBeenCalled();
    await client.loadFlows();
    expect(client.getSnapshot().flowsLoad).toBe("done");
    expect(list).toHaveBeenCalledTimes(4);
  } finally {
    client.dispose();
  }
});

it("FlowSource uses the four default tabs in order and the first nonempty result", async () => {
  const requested: FlowTab[] = [];
  const client = createWaypointClient({
    ...config(),
    flowSource: {
      list: (tab) => {
        requested.push(tab);
        return tab === "recent" ? [{ id: "recent-a", title: "Recent" }] : [];
      },
      setFavourite: () => {},
      run: () => ({ conversationId: "conversation-a" }),
    },
  });
  await client.ready;
  await client.loadFlows();
  expect(requested).toEqual(["favourites", "most-used", "recent", "presets"]);
  expect(client.getSnapshot().flowTab).toBe("recent");
  client.selectFlowTab("presets");
  await client.loadFlows();
  expect(client.getSnapshot().flowTab).toBe("presets");
  client.dispose();
});
it("a configured tab list and all FlowSource actions reach the host", async () => {
  const calls: unknown[] = [];
  const client = createWaypointClient({
    ...config(),
    tabs: ["presets", "favourites"],
    flowSource: {
      list: (tab) => {
        calls.push(tab);
        return [{ id: "flow-a", title: "Example" }];
      },
      setFavourite: (id, favourite) => {
        calls.push([id, favourite]);
      },
      run: (id, values) => {
        calls.push([id, values]);
        return { conversationId: "conversation-a" };
      },
    },
  });
  await client.ready;
  await client.loadFlows();
  expect(Object.keys(client.getSnapshot().flows)).toEqual([
    "presets",
    "favourites",
  ]);
  await client.setFavourite("flow-a", true);
  await client.runFlow("flow-a", { title: "After" });
  expect(calls).toContainEqual(["flow-a", true]);
  expect(calls).toContainEqual(["flow-a", { title: "After" }]);
  client.dispose();
});
it("supports host-defined tab descriptors alongside the exported defaults", async () => {
  const { DEFAULT_FLOW_TABS } = await import("../../src/core/client");
  expect(DEFAULT_FLOW_TABS).toEqual([
    "favourites",
    "most-used",
    "recent",
    "presets",
  ]);
  const tab = { id: "team", labelKey: "host.team" };
  const requested: unknown[] = [];
  const client = createWaypointClient({
    ...config(),
    tabs: [tab],
    flowSource: {
      list: (value) => {
        requested.push(value);
        return [{ id: "team-a", title: "Team flow" }];
      },
      setFavourite: () => {},
      run: () => ({ conversationId: "conversation-a" }),
    },
  });
  await client.ready;
  await client.loadFlows();
  client.selectFlowTab(tab);
  expect(client.getSnapshot().flowTab).toBe("team");
  expect(client.getSnapshot().flows.team).toHaveLength(1);
  expect(requested).toEqual([tab]);
  client.dispose();
});
it("rejects reserved and duplicate host tab ids during construction", () => {
  for (const tabs of [
    [{ id: "favourites", labelKey: "host.label" }],
    [
      { id: "team", labelKey: "host.first" },
      { id: "team", labelKey: "host.second" },
    ],
    ["recent", { id: "recent", labelKey: "host.recent" }],
  ] as const)
    expect(() => createWaypointClient({ ...config(), tabs })).toThrow(
      "Invalid flow tab id",
    );
});
function lists() {
  const calls: {
    resolve(rows: FlowSummary[]): void;
    reject(error: unknown): void;
  }[] = [];
  const list = () =>
    new Promise<FlowSummary[]>((resolve, reject) =>
      calls.push({ resolve, reject }),
    );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
  return { calls, list, settle };
}
it("the list status is the client's own, and only the latest load sets it", async () => {
  const l = lists();
  const client = createWaypointClient({
    ...config(),
    tabs: ["presets"],
    flowSource: {
      list: l.list,
      setFavourite: () => {},
      run: () => ({ conversationId: "conversation-a" }),
    },
  });
  expect(client.getSnapshot().flowsLoad).toBe("idle");
  await client.ready;
  const first = client.loadFlows();
  expect(client.getSnapshot().flowsLoad).toBe("loading");
  await l.settle();
  l.calls[0]!.resolve([{ id: "flow-a", title: "Rename" }]);
  await first;
  expect(client.getSnapshot().flowsLoad).toBe("done");
  const failing = client.loadFlows();
  await l.settle();
  l.calls[1]!.reject(new Error("offline"));
  await expect(failing).rejects.toThrow("offline");
  expect(client.getSnapshot().flowsLoad).toBe("failed");
  const retry = client.loadFlows();
  expect(client.getSnapshot().flowsLoad).toBe("retrying");
  await l.settle();
  l.calls[2]!.resolve([{ id: "flow-a", title: "Rename" }]);
  await retry;
  expect(client.getSnapshot().flowsLoad).toBe("done");
  // A load superseded by a newer one that already finished changes nothing.
  const older = client.loadFlows();
  await l.settle();
  const newer = client.loadFlows();
  await l.settle();
  l.calls[4]!.resolve([{ id: "flow-b", title: "Archive" }]);
  await newer;
  l.calls[3]!.reject(new Error("late"));
  await expect(older).resolves.toBeUndefined();
  expect(client.getSnapshot().flowsLoad).toBe("done");
  expect(client.getSnapshot().flows.presets).toEqual([
    { id: "flow-b", title: "Archive" },
  ]);
  client.dispose();
});
it("an older load that fails while a newer one is pending changes nothing", async () => {
  const l = lists();
  const client = createWaypointClient({
    ...config(),
    tabs: ["presets"],
    flowSource: {
      list: l.list,
      setFavourite: () => {},
      run: () => ({ conversationId: "conversation-a" }),
    },
  });
  await client.ready;
  const older = client.loadFlows();
  await l.settle();
  const newer = client.loadFlows();
  await l.settle();
  l.calls[0]!.reject(new Error("late"));
  await expect(older).resolves.toBeUndefined();
  expect(client.getSnapshot().flowsLoad).toBe("loading");
  expect(client.getSnapshot().flows).toEqual({});
  l.calls[1]!.resolve([{ id: "flow-a", title: "Rename" }]);
  await newer;
  expect(client.getSnapshot().flowsLoad).toBe("done");
  client.dispose();
});
it("a retry superseded by another load is still a retry", async () => {
  const l = lists();
  const client = createWaypointClient({
    ...config(),
    tabs: ["presets"],
    flowSource: {
      list: l.list,
      setFavourite: () => {},
      run: () => ({ conversationId: "conversation-a" }),
    },
  });
  await client.ready;
  const failing = client.loadFlows();
  await l.settle();
  l.calls[0]!.reject(new Error("offline"));
  await expect(failing).rejects.toThrow("offline");
  const retry = client.loadFlows();
  expect(client.getSnapshot().flowsLoad).toBe("retrying");
  const again = client.loadFlows();
  expect(client.getSnapshot().flowsLoad).toBe("retrying");
  await l.settle();
  l.calls.at(-1)!.resolve([]);
  await again;
  await expect(retry).resolves.toBeUndefined();
  expect(client.getSnapshot().flowsLoad).toBe("done");
  client.dispose();
});
it("a favourite written but not reloaded resolves, and the list status says the reload failed", async () => {
  const l = lists();
  const setFavourite = vi.fn(async () => {});
  const client = createWaypointClient({
    ...config(),
    tabs: ["presets"],
    flowSource: {
      list: l.list,
      setFavourite,
      run: () => ({ conversationId: "conversation-a" }),
    },
  });
  await client.ready;
  const write = client.setFavourite("flow-a", true);
  await l.settle();
  l.calls[0]!.reject(new Error("offline"));
  await expect(write).resolves.toBeUndefined();
  expect(setFavourite).toHaveBeenCalledTimes(1);
  expect(client.getSnapshot().flowsLoad).toBe("failed");
  client.dispose();
});
it("a load whose client actions cannot load ends failed, never loading", async () => {
  vi.resetModules();
  vi.doMock("../../src/core/on-demand", () => {
    throw new Error("chunk unavailable");
  });
  try {
    const { createWaypointClient: create } =
      await import("../../src/core/client");
    const client = create({
      ...config(),
      tabs: ["presets"],
      flowSource: {
        list: () => [],
        setFavourite: () => {},
        run: () => ({ conversationId: "conversation-a" }),
      },
    });
    await client.ready;
    await client.loadFlows();
    expect(client.getSnapshot().flowsLoad).toBe("failed");
    client.dispose();
  } finally {
    vi.doUnmock("../../src/core/on-demand");
    vi.resetModules();
  }
});
