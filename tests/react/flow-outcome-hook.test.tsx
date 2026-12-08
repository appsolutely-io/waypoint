// @vitest-environment jsdom
// The hook gives the same outcome as the client: nothing for a run whose
// destination failed to load, the conversation for one that loaded.
import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { WaypointProvider, useFlows } from "../../src/react/index";
import { createWaypointClient } from "../../src/core/client";
import type { Conversation } from "../../src/protocol/generated";
import { config } from "../support/client";

async function run(fail: boolean) {
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      read: async (id) => {
        if (id === "conversation-b" && fail) throw new Error("offline");
        return { protocol: "1.0", id, title: id, messages: [] } as Conversation;
      },
    },
    flowSource: {
      list: () => [],
      setFavourite: () => {},
      run: () => ({ conversationId: "conversation-b" }),
    },
  });
  await client.ready;
  const { result } = renderHook(() => useFlows(), {
    wrapper: ({ children }: { children?: ReactNode }) => (
      <WaypointProvider client={client}>{children}</WaypointProvider>
    ),
  });
  const outcome = await result.current.run("flow-a", {});
  client.dispose();
  return outcome;
}
describe("CK-F2-outcome useFlows().run", () => {
  it("resolves with nothing when the destination read failed", async () => {
    expect(await run(true)).toBeUndefined();
  });
  it("resolves with the conversation when it loaded", async () => {
    expect(await run(false)).toBe("conversation-b");
  });
});
describe("CK-FL27c useFlows().status", () => {
  it("follows the client's list loads, which the hook does not start itself", async () => {
    let fail = true;
    let release!: () => void;
    const client = createWaypointClient({
      ...config(),
      tabs: ["presets"],
      flowSource: {
        list: async () => {
          await new Promise<void>((resolve) => (release = resolve));
          if (fail) throw new Error("offline");
          return [{ id: "flow-a", title: "Rename" }];
        },
        setFavourite: () => {},
        run: () => ({ conversationId: "conversation-a" }),
      },
    });
    await client.ready;
    const { result } = renderHook(() => useFlows(), {
      wrapper: ({ children }: { children?: ReactNode }) => (
        <WaypointProvider client={client}>{children}</WaypointProvider>
      ),
    });
    expect(result.current.status).toBe("idle");
    let load!: Promise<void>;
    act(() => {
      load = result.current.load();
    });
    expect(result.current.status).toBe("loading");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      release();
      await load.catch(() => {});
    });
    expect(result.current.status).toBe("failed");
    fail = false;
    act(() => {
      load = result.current.load();
    });
    expect(result.current.status).toBe("retrying");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      release();
      await load;
    });
    expect(result.current.status).toBe("done");
    client.dispose();
  });
});
