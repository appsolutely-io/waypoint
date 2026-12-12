// The public run entry `client.runFlow`: with a loaded document it checks
// the document's identity, the document the user reviewed and the values
// before the host is called; each logical run carries one run id; and an
// older run's outcome never changes what a newer run kept.
import { describe, expect, it, vi } from "vitest";
import {
  ConversationReadError,
  createWaypointClient,
  type ClientConfig,
  type FlowSource,
} from "../../src/core/client";
import type { Flow } from "../../src/protocol/generated";
import { parseFlow } from "../../src/core/flows";
import { config, platform } from "../support/client";

const flowA: Flow = {
  format: "1.0",
  id: "flow-a",
  title: "Rename",
  kind: "prompt",
  parameters: [
    { name: "title", type: "string", required: true, label: "Title" },
    { name: "count", type: "number", required: false, label: "Count" },
  ],
  tags: [],
  body: "Rename",
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
type Run = { conversationId: string } | undefined;
function setup(
  source: Partial<FlowSource> = {},
  extra: Partial<ClientConfig> = {},
) {
  let current: Flow = flowA;
  const load = vi.fn(async (_id: string): Promise<Flow> =>
    structuredClone(current),
  );
  const run = vi.fn(async (..._args: unknown[]): Promise<Run> => ({
    conversationId: "conversation-a",
  }));
  const client = createWaypointClient({
    ...config(),
    ...extra,
    flowSource: {
      list: () => [],
      setFavourite: () => {},
      run: run as FlowSource["run"],
      load,
      ...source,
    },
  });
  return {
    client,
    load,
    run,
    setDocument: (next: Flow) => (current = next),
  };
}

describe("values are checked against a loaded document before the host runs it", () => {
  it("missing or mistyped values are refused and the host is not called", async () => {
    const h = setup();
    await h.client.ready;
    for (const [values, message] of [
      [{}, "Missing parameter"],
      [{ title: 5 }, "Invalid parameter type"],
      [{ title: "x", count: NaN }, "Invalid parameter type"],
    ] as const)
      await expect(
        h.client.runFlow("flow-a", values),
        JSON.stringify(values),
      ).rejects.toThrow(message);
    expect(h.run).not.toHaveBeenCalled();
    h.client.dispose();
  });

  it("valid values reach the host with the document", async () => {
    const h = setup();
    await h.client.ready;
    await h.client.runFlow("flow-a", { title: "New" });
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(h.run.mock.calls[0]!.slice(0, 3)).toEqual([
      "flow-a",
      { title: "New" },
      flowA,
    ]);
    h.client.dispose();
  });

  it("a source without a loader leaves the values to the host", async () => {
    const h = setup({ load: undefined });
    await h.client.ready;
    await h.client.runFlow("flow-a", { anything: 1 });
    expect(h.run.mock.calls[0]![1]).toEqual({ anything: 1 });
    expect(h.run.mock.calls[0]![2]).toBeUndefined();
    h.client.dispose();
  });

  it("a step the host does not allow is refused before the host runs it", async () => {
    const h = setup({}, { flowOperations: ["items.update"] });
    h.setDocument({
      ...flowA,
      kind: "structured",
      steps: [{ operation: "items.delete", arguments: {} }],
    });
    await h.client.ready;
    await expect(h.client.runFlow("flow-a", { title: "New" })).rejects.toThrow(
      "Unknown operation",
    );
    expect(h.run).not.toHaveBeenCalled();
    h.client.dispose();
  });
});

describe("the document must be the selected request's own", () => {
  it("another request's document is refused by run and prepare, and nothing is kept", async () => {
    const h = setup();
    h.setDocument({ ...flowA, id: "flow-b" });
    await h.client.ready;
    await expect(
      h.client.runFlow("flow-a", { title: "New" }),
    ).rejects.toMatchObject({ code: "refused", id: "flow-identity" });
    await expect(h.client.prepareFlow("flow-a")).rejects.toMatchObject({
      code: "refused",
      id: "flow-identity",
    });
    expect(h.run).not.toHaveBeenCalled();
    h.setDocument(flowA);
    await h.client.runFlow("flow-a", { title: "New" });
    expect(h.load).toHaveBeenCalledTimes(3);
    expect(h.run).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });

  it("an alias runs only when the host declares it", async () => {
    const alias = setup({
      isAlias: (selected, documentId) =>
        selected === "flow-a" && documentId === "flow-b",
    });
    alias.setDocument({ ...flowA, id: "flow-b" });
    await alias.client.ready;
    await alias.client.runFlow("flow-a", { title: "New" });
    expect(alias.run.mock.calls[0]![0]).toBe("flow-a");
    expect((alias.run.mock.calls[0]![2] as Flow).id).toBe("flow-b");
    alias.client.dispose();

    const refused = setup({ isAlias: () => false });
    refused.setDocument({ ...flowA, id: "flow-b" });
    await refused.client.ready;
    await expect(
      refused.client.runFlow("flow-a", { title: "New" }),
    ).rejects.toMatchObject({ code: "refused", id: "flow-identity" });
    expect(refused.run).not.toHaveBeenCalled();
    refused.client.dispose();
  });
});

describe("older runs", () => {
  it("a superseded run's success keeps the document a newer run kept for its Retry", async () => {
    const h = setup();
    await h.client.ready;
    await h.client.prepareFlow("flow-a");
    const a = deferred<Run>();
    const b = deferred<Run>();
    h.run
      .mockImplementationOnce(() => a.promise)
      .mockImplementationOnce(() => b.promise);
    const runA = h.client.runFlow("flow-a", { title: "A" });
    await tick();
    const runB = h.client.runFlow("flow-a", { title: "B" });
    await tick();
    a.resolve(undefined);
    await runA;
    b.reject(new Error("busy"));
    await expect(runB).rejects.toThrow("busy");
    await h.client.runFlow("flow-a", { title: "C" });
    // Still the kept document, never loaded again; each run gets its copy.
    expect(h.load).toHaveBeenCalledTimes(1);
    expect(h.run.mock.calls[2]![2]).toEqual(h.run.mock.calls[0]![2]);
    expect(h.run.mock.calls[2]![2]).not.toBe(h.run.mock.calls[0]![2]);
    h.client.dispose();
  });

  it("a superseded run's failure resolves with nothing", async () => {
    const h = setup();
    await h.client.ready;
    const a = deferred<Run>();
    h.run.mockImplementationOnce(() => a.promise);
    const runA = h.client.runFlow("flow-a", { title: "A" });
    await tick();
    await h.client.runFlow("flow-a", { title: "B" });
    a.reject(new Error("late"));
    await expect(runA).resolves.toBeUndefined();
    h.client.dispose();
  });
  it("a superseded run whose document load fails resolves with nothing", async () => {
    const h = setup();
    await h.client.ready;
    const loadA = deferred<Flow>();
    h.load.mockImplementationOnce(() => loadA.promise);
    const runA = h.client.runFlow("flow-a", { title: "A" });
    await tick();
    const runB = h.client.runFlow("flow-a", { title: "B" });
    await tick();
    loadA.reject(new Error("offline"));
    await expect(runA).resolves.toBeUndefined();
    await expect(runB).resolves.toBe("conversation-a");
    expect(h.run).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });
});

describe("the run id", () => {
  it("each logical run has its own id from the platform, unless one is given", async () => {
    let next = 0;
    const ids = vi.fn(() => `run-${++next}`);
    const h = setup({}, { platform: { ...platform, ids } });
    await h.client.ready;
    const first = h.client.flowRunId();
    const second = h.client.flowRunId();
    expect(first).toMatch(/^run-\d+$/);
    expect(second).toMatch(/^run-\d+$/);
    expect(first).not.toBe(second);
    await h.client.runFlow("flow-a", { title: "A" });
    await h.client.runFlow("flow-a", { title: "B" });
    await h.client.runFlow("flow-a", { title: "C" }, { runId: "r1" });
    const runIds = h.run.mock.calls.map(
      (call) => (call[3] as { runId: string } | undefined)?.runId,
    );
    expect(runIds[0]).toMatch(/^run-\d+$/);
    expect(runIds[1]).toMatch(/^run-\d+$/);
    expect(new Set([first, second, runIds[0], runIds[1]]).size).toBe(4);
    expect(runIds[2]).toBe("r1");
    h.client.dispose();
  });
});

describe("the document the user reviewed", () => {
  const v2: Flow = {
    ...flowA,
    parameters: [
      ...flowA.parameters,
      { name: "note", type: "string", required: false, label: "Note" },
    ],
  };
  it("a run against a document that changed since its review is refused", async () => {
    const h = setup();
    await h.client.ready;
    const v1 = (await h.client.prepareFlow("flow-a")) as Flow;
    await h.client.prepareFlow();
    h.setDocument(v2);
    await expect(
      h.client.runFlow("flow-a", { title: "New" }, { reviewed: v1 }),
    ).rejects.toMatchObject({ code: "refused", id: "flow-changed" });
    expect(h.run).not.toHaveBeenCalled();
    h.client.dispose();
  });

  it("the same document with its keys in another order runs", async () => {
    const h = setup();
    await h.client.ready;
    const v1 = (await h.client.prepareFlow("flow-a")) as Flow;
    await h.client.prepareFlow();
    h.setDocument({
      body: flowA.body,
      tags: [],
      parameters: flowA.parameters.map(({ name, type, required, label }) => ({
        label,
        required,
        type,
        name,
      })),
      kind: flowA.kind,
      title: flowA.title,
      id: flowA.id,
      format: flowA.format,
    });
    await h.client.runFlow("flow-a", { title: "New" }, { reviewed: v1 });
    expect(h.run).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });
});

describe("documents taken at load", () => {
  const structured = (args: unknown) =>
    ({
      ...flowA,
      kind: "structured",
      parameters: [],
      steps: [{ operation: "items.update", arguments: args }],
    }) as Flow;

  it("a loaded object the host changes after prepare changes neither the reviewed document nor the run", async () => {
    const source = structuredClone(flowA);
    const h = setup({ load: async () => source });
    await h.client.ready;
    const reviewed = (await h.client.prepareFlow("flow-a")) as Flow;
    source.title = "Changed by the host";
    await h.client.runFlow("flow-a", { title: "A" }, { reviewed });
    expect(reviewed.title).toBe("Rename");
    expect(h.run).toHaveBeenCalledTimes(1);
    expect((h.run.mock.calls[0]![2] as Flow).title).toBe("Rename");
    h.client.dispose();
  });

  it("values JSON cannot represent are converted once, so the run gets what was reviewed", async () => {
    const h = setup(
      { load: async () => structured({ n: Infinity, gone: undefined }) },
      { flowOperations: ["items.update"] },
    );
    await h.client.ready;
    const reviewed = (await h.client.prepareFlow("flow-a")) as Flow;
    expect(reviewed.steps![0]!.arguments).toStrictEqual({ n: null });
    await h.client.runFlow("flow-a", {}, { reviewed });
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(
      (h.run.mock.calls[0]![2] as Flow).steps![0]!.arguments,
    ).toStrictEqual({ n: null });
    h.client.dispose();
  });

  it("a YAML `.inf` in step arguments is reviewed and run as the same null", async () => {
    const yaml =
      '---\nformat: "1.0"\nid: flow-a\ntitle: Rename\nkind: structured\nparameters: []\nsteps:\n  - operation: items.update\n    arguments: {n: .inf, list: [.nan]}\ntags: []\n---\n';
    const h = setup(
      { load: () => parseFlow(yaml, ["items.update"]) },
      { flowOperations: ["items.update"] },
    );
    await h.client.ready;
    const reviewed = (await h.client.prepareFlow("flow-a")) as Flow;
    await h.client.runFlow("flow-a", {}, { reviewed });
    expect(h.run).toHaveBeenCalledTimes(1);
    const ran = (h.run.mock.calls[0]![2] as Flow).steps![0]!.arguments;
    expect(reviewed.steps![0]!.arguments).toStrictEqual(ran);
    expect(ran).toStrictEqual({ n: null, list: [null] });
    h.client.dispose();
  });

  it("a document nested too deeply to check is refused as invalid data", async () => {
    let deep: unknown = "{{x}}";
    for (let level = 0; level < 10000; level++) deep = { level: deep };
    const h = setup(
      { load: async () => structured({ deep }) },
      { flowOperations: ["items.update"] },
    );
    await h.client.ready;
    await expect(h.client.prepareFlow("flow-a")).rejects.toThrow(
      "Invalid flow data",
    );
    await expect(h.client.runFlow("flow-a", {})).rejects.toThrow(
      "Invalid flow data",
    );
    expect(h.run).not.toHaveBeenCalled();
    h.client.dispose();
  });

  it("a deeply nested extra field is refused as invalid data, also for a run with a reviewed document", async () => {
    let deep: unknown = 1;
    for (let level = 0; level < 10000; level++) deep = { level: deep };
    const h = setup({ load: async () => ({ ...flowA, extra: deep }) as Flow });
    await h.client.ready;
    await expect(h.client.prepareFlow("flow-a")).rejects.toThrow(
      "Invalid flow data",
    );
    await expect(
      h.client.runFlow("flow-a", { title: "A" }, { reviewed: flowA }),
    ).rejects.toThrow("Invalid flow data");
    expect(h.run).not.toHaveBeenCalled();
    h.client.dispose();
  });

  it("a loader that returns nothing is an invalid document, never a run without one", async () => {
    for (const value of [undefined, null]) {
      const h = setup({ load: async () => value as unknown as Flow });
      await h.client.ready;
      await expect(
        h.client.runFlow("flow-a", { title: "A" }),
        String(value),
      ).rejects.toThrow("Invalid flow");
      expect(h.run, String(value)).not.toHaveBeenCalled();
      h.client.dispose();
    }
  });

  it("the document prepareFlow returns is the caller's copy; changing it changes no run", async () => {
    const h = setup();
    await h.client.ready;
    const shown = (await h.client.prepareFlow("flow-a")) as Flow;
    shown.title = "Changed by the caller";
    await h.client.runFlow("flow-a", { title: "A" });
    expect(h.load).toHaveBeenCalledTimes(1);
    expect((h.run.mock.calls[0]![2] as Flow).title).toBe("Rename");
    h.client.dispose();
  });

  it("a reviewed document of the host's own is compared as JSON data, as the loaded one was taken", async () => {
    const h = setup({
      load: async () => ({ ...flowA, at: new Date(0) }) as unknown as Flow,
    });
    await h.client.ready;
    const reviewed = { ...flowA, at: new Date(0) } as unknown as Flow;
    await h.client.runFlow("flow-a", { title: "A" }, { reviewed });
    expect(h.run).toHaveBeenCalledTimes(1);
    const cycle = { ...flowA } as Record<string, unknown>;
    cycle.self = cycle;
    await expect(
      h.client.runFlow("flow-a", { title: "A" }, { reviewed: cycle as Flow }),
    ).rejects.toThrow("Invalid flow data");
    expect(h.run).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });

  it("a function where a document belongs is invalid data, loaded or reviewed", async () => {
    const loads = setup({ load: async () => (() => flowA) as unknown as Flow });
    await loads.client.ready;
    await expect(loads.client.prepareFlow("flow-a")).rejects.toThrow(
      "Invalid flow data",
    );
    await expect(
      loads.client.runFlow("flow-a", { title: "A" }),
    ).rejects.toThrow("Invalid flow data");
    loads.client.dispose();
    const h = setup();
    await h.client.ready;
    await expect(
      h.client.runFlow(
        "flow-a",
        { title: "A" },
        { reviewed: (() => flowA) as unknown as Flow },
      ),
    ).rejects.toThrow("Invalid flow data");
    expect(h.run).not.toHaveBeenCalled();
    h.client.dispose();
  });

  it("a document JSON cannot carry is refused as invalid data", async () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const getter = {
      get n(): never {
        throw new TypeError("no");
      },
    };
    for (const [name, args] of [
      ["cycle", cycle],
      ["BigInt", { n: BigInt(1) }],
      ["throwing getter", getter],
    ] as const) {
      const h = setup(
        { load: async () => structured(args) },
        { flowOperations: ["items.update"] },
      );
      await h.client.ready;
      await expect(h.client.prepareFlow("flow-a"), name).rejects.toThrow(
        "Invalid flow data",
      );
      await expect(h.client.runFlow("flow-a", {}), name).rejects.toThrow(
        "Invalid flow data",
      );
      expect(h.run, name).not.toHaveBeenCalled();
      h.client.dispose();
    }
  });
});

describe("the values a run sends", () => {
  const withDefault: Flow = {
    ...flowA,
    parameters: [
      { name: "title", type: "string", required: true, label: "Title" },
      {
        name: "count",
        type: "number",
        required: false,
        label: "Count",
        default: 2,
      },
    ],
  };

  it("a given null is a mistyped value, never the default", async () => {
    const h = setup();
    h.setDocument(withDefault);
    await h.client.ready;
    await expect(
      h.client.runFlow("flow-a", { title: "A", count: null }),
    ).rejects.toThrow("Invalid parameter type");
    expect(h.run).not.toHaveBeenCalled();
    h.client.dispose();
  });

  it("the host gets the checked values: own ones, defaults filled, in its own copy", async () => {
    const h = setup();
    h.setDocument(withDefault);
    await h.client.ready;
    const values = Object.create({ count: 5, extra: 1 }) as Record<
      string,
      unknown
    >;
    values.title = "A";
    await h.client.runFlow("flow-a", values);
    const sent = h.run.mock.calls[0]![1] as Record<string, unknown>;
    expect(sent).toStrictEqual({ title: "A", count: 2 });
    values.title = "B";
    expect(sent.title).toBe("A");
    expect(sent).not.toBe(values);
    h.client.dispose();
  });

  it("without a loader the host gets an own-properties copy and owns the review", async () => {
    const h = setup({ load: undefined });
    await h.client.ready;
    const values = Object.create({ inherited: 1 }) as Record<string, unknown>;
    values.title = "A";
    await h.client.runFlow("flow-a", values, {
      reviewed: { ...flowA, title: "Other" },
    });
    expect(h.run).toHaveBeenCalledTimes(1);
    const sent = h.run.mock.calls[0]![1] as Record<string, unknown>;
    expect(sent).toStrictEqual({ title: "A" });
    values.title = "B";
    expect(sent.title).toBe("A");
    expect(h.run.mock.calls[0]![2]).toBeUndefined();
    h.client.dispose();
  });

  it("with a document the host gets only declared parameters that have a value", async () => {
    const h = setup();
    h.setDocument({
      ...withDefault,
      parameters: [
        ...withDefault.parameters!,
        { name: "note", type: "string", required: false, label: "Note" },
      ],
    });
    await h.client.ready;
    await h.client.runFlow("flow-a", { title: "A", extra: "own" });
    const sent = h.run.mock.calls[0]![1] as Record<string, unknown>;
    expect(sent).toStrictEqual({ title: "A", count: 2 });
    expect(Object.hasOwn(sent, "note")).toBe(false);
    h.client.dispose();
  });

  it("without a loader the values go through JSON: converted, or refused when JSON cannot write them", async () => {
    const h = setup({ load: undefined });
    await h.client.ready;
    await h.client.runFlow("flow-a", {
      at: new Date(0),
      n: Number.NaN,
      f: () => 1,
    });
    expect(h.run.mock.calls[0]![1]).toStrictEqual({
      at: "1970-01-01T00:00:00.000Z",
      n: null,
    });
    await expect(h.client.runFlow("flow-a", { n: BigInt(1) })).rejects.toThrow(
      "Invalid parameter type",
    );
    expect(h.run).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });

  it("without a loader an own toJSON key is one more property, never the whole copy", async () => {
    const h = setup({ load: undefined });
    await h.client.ready;
    await h.client.runFlow("flow-a", {
      title: "A",
      toJSON: () => 1,
      list: [() => 1, undefined],
    });
    expect(h.run.mock.calls[0]![1]).toStrictEqual({
      title: "A",
      list: [null, null],
    });
    h.client.dispose();
  });

  it("with a document each value is read once, and the host gets the value that was checked", async () => {
    const h = setup();
    h.setDocument(withDefault);
    await h.client.ready;
    let reads = 0;
    const values = {
      get title() {
        reads += 1;
        return reads === 1 ? "A" : 1;
      },
    };
    await h.client.runFlow("flow-a", values);
    expect(reads).toBe(1);
    expect(h.run.mock.calls[0]![1]).toStrictEqual({ title: "A", count: 2 });
    h.client.dispose();
  });
});

describe("a conversation that is not available", () => {
  // A transport whose reads can be switched to a missing conversation.
  function gone(extra: Partial<FlowSource> = {}) {
    let missing = false;
    const base = config();
    const h = setup(extra, {
      transport: {
        ...base.transport,
        read: async (id) => {
          if (missing) throw new ConversationReadError(id, 404);
          return { protocol: "1.0", id, title: "Chat", messages: [] };
        },
      },
    });
    return { ...h, vanish: () => (missing = true) };
  }
  it.each(["on the first read", "after a read"])(
    "runFlow does nothing while the conversation is unavailable (%s)",
    async (when) => {
      const h = gone();
      if (when === "on the first read") h.vanish();
      await h.client.ready;
      if (when === "after a read") {
        h.vanish();
        await h.client.refresh();
      }
      await tick();
      expect(h.client.getSnapshot().conversationUnavailable).toBe(true);
      expect(
        await h.client.runFlow("flow-a", { title: "New" }),
      ).toBeUndefined();
      expect(h.run).not.toHaveBeenCalled();
      // Refused before the document is even asked for.
      expect(h.load).not.toHaveBeenCalled();
      h.client.dispose();
    },
  );
  it("runFlow stops before the host when the conversation turns unavailable during the document load", async () => {
    const hold = deferred<void>();
    const h = gone({
      load: async () => {
        await hold.promise;
        return structuredClone(flowA);
      },
    });
    await h.client.ready;
    const running = h.client.runFlow("flow-a", { title: "New" });
    await tick();
    h.vanish();
    await h.client.refresh();
    expect(h.client.getSnapshot().conversationUnavailable).toBe(true);
    hold.resolve();
    expect(await running).toBeUndefined();
    expect(h.run).not.toHaveBeenCalled();
    h.client.dispose();
  });
  it("runFlow does not ask for the document when the conversation turns unavailable before the runner starts", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.resetModules();
    vi.doMock("../../src/core/on-demand", async (importOriginal) => {
      await held;
      return importOriginal<typeof import("../../src/core/on-demand")>();
    });
    try {
      const { createWaypointClient: create, ConversationReadError: Missing } =
        await import("../../src/core/client");
      let missing = false;
      const base = config();
      const load = vi.fn(async () => structuredClone(flowA));
      const run = vi.fn(async () => ({ conversationId: "conversation-a" }));
      const client = create({
        ...config(),
        transport: {
          ...base.transport,
          read: async (id) => {
            if (missing) throw new Missing(id, 404);
            return { protocol: "1.0", id, title: "Chat", messages: [] };
          },
        },
        flowSource: {
          list: () => [],
          setFavourite: () => {},
          load,
          run,
        },
      });
      await client.ready;
      const running = client.runFlow("flow-a", { title: "New" });
      await tick();
      expect(load).not.toHaveBeenCalled();
      missing = true;
      await client.refresh();
      expect(client.getSnapshot().conversationUnavailable).toBe(true);
      release();
      expect(await running).toBeUndefined();
      expect(load).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
      client.dispose();
    } finally {
      release();
      vi.doUnmock("../../src/core/on-demand");
      vi.resetModules();
    }
  });
});
