// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  createMemoryStorage,
  createWaypointClient,
  type ClientConfig,
  type WaypointClient,
} from "../../src/core/client";
import {
  defaults,
  WaypointChat,
  WaypointProvider,
  type ButtonProps,
} from "../../src/react/ui";
import { config } from "../support/client";

const opened: WaypointClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of opened.splice(0)) client.dispose();
  vi.restoreAllMocks();
});

async function make(
  extra: Partial<ClientConfig> = {},
): Promise<WaypointClient> {
  const client = createWaypointClient(
    config({
      accountId: `account-${opened.length}`,
      storage: createMemoryStorage(true),
      ...extra,
    }),
  );
  opened.push(client);
  await client.ready;
  return client;
}

async function show(first: WaypointClient) {
  const kept = new Map<string, () => void>();
  function KeepingButton(props: ButtonProps) {
    const name =
      typeof props.children === "string" ? props.children : props.label;
    if (name && props.onPress && !kept.has(name)) kept.set(name, props.onPress);
    return <defaults.button {...props} />;
  }
  const chat = (client: WaypointClient) => (
    <WaypointProvider client={client} primitives={{ button: KeepingButton }}>
      <WaypointChat
        conversations={[{ id: "other-conversation", title: "Other chat" }]}
      />
    </WaypointProvider>
  );
  const view = render(chat(first));
  await act(() => vi.dynamicImportSettled());
  return {
    async replace(client: WaypointClient): Promise<void> {
      await act(async () => {
        view.rerender(chat(client));
        await vi.dynamicImportSettled();
      });
    },
    async keep(name: string): Promise<() => void> {
      await screen.findByRole("button", { name });
      const press = kept.get(name);
      if (!press) throw new Error(`No kept ${name} callback`);
      return press;
    },
  };
}

it("a kept Send calls only the client that rendered it after replacement", async () => {
  const first = await make();
  const second = await make();
  await first.setDraft("Earlier draft");
  const firstSend = vi.spyOn(first, "send");
  const secondSend = vi.spyOn(second, "send");
  const view = await show(first);
  const press = await view.keep("Send");
  await view.replace(second);
  await act(async () => press());
  expect(firstSend).toHaveBeenCalledTimes(1);
  expect(firstSend).toHaveBeenCalledWith([]);
  expect(secondSend).toHaveBeenCalledTimes(0);
});

for (const [name, operation] of [
  ["Retry", "retry"],
  ["Withdraw", "withdraw"],
  ["Dismiss", "dismiss"],
] as const)
  it(`a kept failed-message ${name} calls only the client that rendered it after replacement`, async () => {
    const base = config();
    const first = await make({
      transport: {
        ...base.transport,
        send: async () => {
          throw { code: "refused" };
        },
      },
    });
    const second = await make();
    await first.setDraft("Unsent message");
    await first.send();
    await waitFor(() =>
      expect(first.getSnapshot().pending[0]?.failure?.code).toBe("refused"),
    );
    const pending = first.getSnapshot().pending[0]!;
    const firstOperation = vi.spyOn(first, operation);
    const secondOperation = vi.spyOn(second, operation);
    const view = await show(first);
    const press = await view.keep(name);
    await view.replace(second);
    await act(async () => press());
    expect(firstOperation).toHaveBeenCalledTimes(1);
    expect(firstOperation).toHaveBeenCalledWith(pending.id);
    expect(secondOperation).toHaveBeenCalledTimes(0);
  });

async function flowClient(): Promise<WaypointClient> {
  return make({
    tabs: ["presets"],
    flowSource: {
      list: () => [{ id: "flow-a", title: "Rename" }],
      setFavourite: () => {},
      run: async () => ({ conversationId: "conversation-a" }),
      load: async () => ({
        format: "1.0",
        id: "flow-a",
        title: "Rename",
        kind: "prompt",
        parameters: [
          {
            name: "title",
            type: "string",
            required: false,
            label: "Title",
            default: "Chosen",
          },
        ],
        tags: [],
        body: "Rename",
      }),
    },
  });
}

it("a kept flow Run calls only the client that rendered it after replacement", async () => {
  const first = await flowClient();
  const second = await flowClient();
  const firstRun = vi.spyOn(first, "runFlow");
  const secondRun = vi.spyOn(second, "runFlow");
  const view = await show(first);
  fireEvent.click(await screen.findByRole("button", { name: "Rename" }));
  const press = await view.keep("Run");
  await view.replace(second);
  await act(async () => press());
  expect(firstRun).toHaveBeenCalledTimes(1);
  expect(firstRun).toHaveBeenCalledWith(
    "flow-a",
    { title: "Chosen" },
    expect.objectContaining({
      reviewed: expect.objectContaining({ id: "flow-a" }),
    }),
  );
  expect(secondRun).toHaveBeenCalledTimes(0);
});

it("a kept flow favourite calls only the client that rendered it after replacement", async () => {
  const first = await flowClient();
  const second = await flowClient();
  const firstFavourite = vi.spyOn(first, "setFavourite");
  const secondFavourite = vi.spyOn(second, "setFavourite");
  const view = await show(first);
  const press = await view.keep("Favourite: Rename");
  await view.replace(second);
  await act(async () => press());
  expect(firstFavourite).toHaveBeenCalledTimes(1);
  expect(firstFavourite).toHaveBeenCalledWith("flow-a", true);
  expect(secondFavourite).toHaveBeenCalledTimes(0);
});

it("a kept conversation choice calls only the client that rendered it after replacement", async () => {
  const first = await make();
  const second = await make();
  const firstSwitch = vi.spyOn(first, "switchConversation");
  const secondSwitch = vi.spyOn(second, "switchConversation");
  const view = await show(first);
  const press = await view.keep("Other chat");
  await view.replace(second);
  await act(async () => press());
  expect(firstSwitch).toHaveBeenCalledTimes(1);
  expect(firstSwitch).toHaveBeenCalledWith("other-conversation");
  expect(secondSwitch).toHaveBeenCalledTimes(0);
});
