import { expect, it, vi } from "vitest";
import {
  ConversationReadError,
  createWaypointClient,
  type ClientConfig,
} from "../../src/core/client";
import { config, createManualClock, flush } from "../support/client";
import { returnedPromise, type ReturnedKind } from "../support/promise";

type Site = "page" | "startup" | "rebind";
type Failure = "none" | "reject" | "throw";
const completion = async (
  site: Site,
  kind: ReturnedKind,
  cancelAt = Infinity,
  failure: Failure = "none",
) => {
  const cfg = config();
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("host request failed");
  let tick = 0;
  let active = site === "startup";
  let negotiations = 0;
  let expired = false;
  const effects: number[] = [];
  const receivers: boolean[] = [];
  const advance = (): void => {
    if (++tick === cancelAt) client.dispose();
    if (tick < 40) queueMicrotask(advance);
  };
  const result = <T>(value: T): Promise<T> => {
    queueMicrotask(advance);
    if (failure === "throw") throw original;
    return failure === "reject"
      ? (returnedPromise(kind, original, true) as Promise<T>)
      : returnedPromise(kind, value);
  };
  cfg.transport.negotiate = function () {
    const answer = {
      protocol: "1.0",
      capabilities: [],
      agreementId: ++negotiations === 1 ? "old" : "new",
    };
    if (active && site !== "page") {
      receivers.push(this === cfg.transport);
      return result(answer);
    }
    return Promise.resolve(answer);
  };
  cfg.transport.read = (id, context) => {
    if (expired && context?.agreementId === "old")
      throw new ConversationReadError(id, 409, {
        code: "agreement-expired",
        id: "agreement",
      });
    if (active && site !== "page") effects.push(tick);
    return Promise.resolve({
      protocol: "1.0",
      id,
      title: "Chat",
      messages: [],
    });
  };
  if (site === "page")
    cfg.transport.readPage = function (id) {
      const value = {
        conversation: {
          protocol: "1.0",
          id,
          title: active ? "Ordered" : "Chat",
          messages: [],
        },
        snapshotId: "snapshot",
        olderCursor: null,
        heldClientMessageIds: [],
        outline: [],
      };
      if (active) {
        receivers.push(this === cfg.transport);
        return result(value);
      }
      return Promise.resolve(value);
    };
  const client = createWaypointClient(cfg);
  let off = () => {};
  try {
    await client.ready;
    if (site === "page") {
      off = client.subscribe(() => {
        if (
          client.getSnapshot().conversation?.title === "Ordered" &&
          !effects.length
        )
          effects.push(tick);
      });
      active = true;
      await client.refresh();
    } else if (site === "rebind") {
      active = true;
      expired = true;
      await client.refresh();
    }
    await flush(2);
    return {
      effects,
      receivers,
      original,
      problem: client.getSnapshot().problem,
      conversationId: client.getSnapshot().conversation?.id,
      conversationUnavailable: client.getSnapshot().conversationUnavailable,
      reports: diagnostic.mock.calls.filter(
        ([name]) =>
          name ===
          `Waypoint transport.${site === "page" ? "readPage" : "negotiate"} failed`,
      ),
    };
  } finally {
    off();
    client.dispose();
    diagnostic.mockRestore();
  }
};

// Measured from publication and the next read on the unobserved public client.
const COMPLETION: Record<Site, Record<ReturnedKind, number>> = {
  page: { native: 8, foreign: 8, subclass: 8, thenable: 7 },
  startup: { native: 3, foreign: 3, subclass: 3, thenable: 0 },
  rebind: { native: 2, foreign: 2, subclass: 2, thenable: 0 },
};
for (const site of ["page", "startup", "rebind"] as const) {
  // The deadline consumer requires catch/then, as the transport Promise contract does.
  const kinds: ReturnedKind[] =
    site === "page"
      ? ["native", "foreign", "subclass", "thenable"]
      : ["native", "foreign", "subclass"];
  for (const kind of kinds) {
    for (const cancellation of ["none", "before", "after"] as const)
      it(`preserves public ${site} ${kind} completion with ${cancellation} cancellation`, async () => {
        const tick = COMPLETION[site][kind];
        const observed = await completion(
          site,
          kind,
          cancellation === "none"
            ? Infinity
            : tick + (cancellation === "after" ? 1 : 0),
        );
        expect(observed.receivers).toEqual([true]);
        expect(observed.reports).toEqual([]);
        expect(observed.effects).toEqual(
          cancellation === "before" ? [] : [tick],
        );
      });
    for (const cancelled of [false, true])
      it(`reports a public ${site} ${kind} rejection ${cancelled ? "zero times after cancellation" : "once"}`, async () => {
        const observed = await completion(
          site,
          kind,
          cancelled ? 1 : Infinity,
          "reject",
        );
        expect(observed.receivers).toEqual([true]);
        expect(observed.effects).toEqual([]);
        expect(observed.reports).toEqual(
          cancelled
            ? []
            : [
                [
                  `Waypoint transport.${site === "page" ? "readPage" : "negotiate"} failed`,
                  observed.original,
                ],
              ],
        );
      });
  }
  it(`reports a synchronous public ${site} throw once`, async () => {
    const observed = await completion(site, "native", Infinity, "throw");
    if (site !== "page") {
      expect(observed.problem).toEqual({
        code: "unavailable",
        id: site === "startup" ? "negotiation" : "agreement",
      });
      expect(observed.conversationId).toBe(
        site === "startup" ? undefined : "conversation-a",
      );
      expect(observed.conversationUnavailable).toBe(false);
    }
    expect(observed.effects).toEqual([]);
    expect(observed.reports).toEqual([
      [
        `Waypoint transport.${site === "page" ? "readPage" : "negotiate"} failed`,
        observed.original,
      ],
    ]);
  });
}

for (const site of ["startup", "rebind"] as const)
  it(`reports a ${site} negotiation rejection once after its budget expires`, async () => {
    const cfg = config();
    const manual = createManualClock();
    cfg.platform = { ...cfg.platform, clock: manual.clock };
    let reject!: (error: unknown) => void;
    const promise = new Promise<
      Awaited<ReturnType<ClientConfig["transport"]["negotiate"]>>
    >((_resolve, failed) => {
      reject = failed;
    });
    const original = new Error("late negotiation failure");
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown): void => {
      unhandled.push(error);
    };
    process.on("unhandledRejection", onUnhandled);
    let expired = false;
    const negotiate = vi.fn(() => promise);
    if (site === "rebind")
      negotiate.mockImplementationOnce(() =>
        Promise.resolve({
          protocol: "1.0",
          capabilities: [],
          agreementId: "old",
        }),
      );
    cfg.transport.negotiate = negotiate;
    const read = vi.fn((id: string, context?: { agreementId?: string }) => {
      if (expired && context?.agreementId === "old")
        throw new ConversationReadError(id, 409, {
          code: "agreement-expired",
          id: "agreement",
        });
      return Promise.resolve({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [],
      });
    });
    cfg.transport.read = read;
    const client = createWaypointClient(cfg);
    try {
      if (site === "rebind") {
        await client.ready;
        expired = true;
        await client.refresh();
      }
      await flush(2);
      expect(negotiate).toHaveBeenCalledTimes(site === "startup" ? 1 : 2);
      await manual.advance(10000);
      await client.ready;
      const before = client.getSnapshot();
      expect(before.problem).toEqual({
        code: "unavailable",
        id: site === "startup" ? "negotiation" : "agreement",
      });
      const reads = read.mock.calls.length;
      reject(original);
      await flush(2);
      expect(
        diagnostic.mock.calls.filter(
          ([name]) => name === "Waypoint transport.negotiate failed",
        ),
      ).toEqual([["Waypoint transport.negotiate failed", original]]);
      expect(client.getSnapshot().problem).toEqual(before.problem);
      expect(read).toHaveBeenCalledTimes(reads);
      expect(unhandled).toEqual([]);
    } finally {
      client.dispose();
      process.off("unhandledRejection", onUnhandled);
      diagnostic.mockRestore();
    }
  });

it("does not attribute a negotiation deadline timer failure to the transport", async () => {
  const cfg: ClientConfig = config();
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("timer unavailable");
  const clock = cfg.platform.clock;
  let fail = false;
  cfg.platform = {
    ...cfg.platform,
    clock: {
      ...clock,
      setTimeout(fn, ms) {
        if (fail) {
          fail = false;
          throw original;
        }
        return clock.setTimeout(fn, ms);
      },
    },
  };
  cfg.transport.negotiate = () => {
    fail = true;
    return Promise.resolve({ protocol: "1.0", capabilities: [] });
  };
  const client = createWaypointClient(cfg);
  try {
    await client.ready;
    expect(diagnostic.mock.calls.map(([name]) => name)).not.toContain(
      "Waypoint transport.negotiate failed",
    );
    expect(diagnostic.mock.calls.some(([, error]) => error === original)).toBe(
      true,
    );
  } finally {
    client.dispose();
    diagnostic.mockRestore();
  }
});
