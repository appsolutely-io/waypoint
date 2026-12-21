// The copy of a flow document that the host's run receives is made by the
// core, not by a host callback: a failure to copy ends the run like any other
// step before the host is called. A current run rejects with it; a run that
// was superseded meanwhile returns, as it does for every other failure.
import { afterEach, expect, it, vi } from "vitest";
import {
  createWaypointClient,
  type WaypointClient,
} from "../../src/core/client";
import type { Flow } from "../../src/protocol/generated";
import { config } from "../support/client";

const copy = vi.hoisted(() => ({ fails: false }));
vi.mock("../../src/core/flows", async (importOriginal) => {
  const flows = await importOriginal<typeof import("../../src/core/flows")>();
  return {
    ...flows,
    jsonData: (value: unknown) => {
      if (copy.fails) throw new Error("not JSON data");
      return flows.jsonData(value);
    },
  };
});

const document: Flow = {
  format: "1.0",
  id: "flow-a",
  title: "Rename",
  kind: "prompt",
  parameters: [
    { name: "title", type: "string", required: true, label: "Title" },
  ],
  tags: [],
  body: "Rename",
};

const clients: WaypointClient[] = [];
afterEach(() => {
  copy.fails = false;
  clients.splice(0).forEach((client) => client.dispose());
  vi.restoreAllMocks();
});
const open = () => {
  const run = vi.fn(async () => ({ conversationId: "conversation-a" }));
  const client = createWaypointClient({
    ...config(),
    flowSource: {
      list: () => [],
      setFavourite: () => {},
      load: async () => structuredClone(document),
      run,
    },
  });
  clients.push(client);
  return { client, run };
};

it("rejects with the copy failure while the run is current, without calling the host or reporting it", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { client, run } = open();
  await client.ready;
  copy.fails = true;
  await expect(client.runFlow("flow-a", { title: "New" })).rejects.toThrow(
    "not JSON data",
  );
  expect(run).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});

it("returns without rejecting when the run was superseded before the copy failed", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { client, run } = open();
  await client.ready;
  copy.fails = true;
  // The values are read just before the copy: ending the client there
  // supersedes the run at the last moment.
  const values = {};
  Object.defineProperty(values, "title", {
    enumerable: true,
    get: () => {
      client.dispose();
      return "New";
    },
  });
  await expect(client.runFlow("flow-a", values)).resolves.toBeUndefined();
  expect(run).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});
