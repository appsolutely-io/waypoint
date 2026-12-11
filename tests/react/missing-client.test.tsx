// @vitest-environment jsdom
// Where a client comes from: the `client` prop or argument, the provider,
// both (the prop or argument wins), or neither (a developer error that has
// to be loud, never an empty conversation).
import type { ReactElement, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, renderHook } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import {
  ConversationRail,
  FormFillFields,
  FormFillPopup,
  PlanDiagram,
  RecoveryPanel,
  Widget,
  WaypointChat,
  WaypointProvider,
  useBlockReply,
  useComposer,
  useConversation,
  useFlows,
  usePlan,
  usePlanView,
  useWaypointClient,
  useWaypointMessage,
  useWaypointSelector,
  useWaypointSnapshot,
} from "../../src/react/index";
import { createWaypointClient } from "../../src/core/client";
import type { WaypointClient } from "../../src/core/client";
import { renderWithWaypoint } from "../../src/testing/index";
import { config } from "../support/client";
afterEach(cleanup);

async function clientFor(conversationId: string): Promise<WaypointClient> {
  const client = createWaypointClient(config({ conversationId }));
  await client.ready;
  return client;
}
// The client a render used is the one it subscribed to.
function watch(client: WaypointClient) {
  return vi.spyOn(client, "subscribe");
}
function inProvider(client: WaypointClient) {
  return ({ children }: { children?: ReactNode }) => (
    <WaypointProvider client={client}>{children}</WaypointProvider>
  );
}
// React logs the error it rethrows; the test asserts the throw itself.
function quiet<T>(run: () => T): T {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    return run();
  } finally {
    error.mockRestore();
  }
}

describe("the chat", () => {
  it("the chat shows its own client prop", async () => {
    const own = await clientFor("own");
    const used = watch(own);
    const view = render(<WaypointChat client={own} />);
    expect(used).toHaveBeenCalled();
    expect(
      view.container.querySelector('[data-part="transcript"]'),
    ).toBeTruthy();
  });
  it("the chat shows the provider's client", async () => {
    const provided = await clientFor("provided");
    const used = watch(provided);
    const view = render(<WaypointChat />, { wrapper: inProvider(provided) });
    expect(used).toHaveBeenCalled();
    expect(
      view.container.querySelector('[data-part="transcript"]'),
    ).toBeTruthy();
  });
  it("the chat's own client wins over the provider's", async () => {
    const own = await clientFor("own");
    const provided = await clientFor("provided");
    const ownUsed = watch(own);
    const providedUsed = watch(provided);
    render(<WaypointChat client={own} />, { wrapper: inProvider(provided) });
    expect(ownUsed).toHaveBeenCalled();
    expect(providedUsed).not.toHaveBeenCalled();
  });
  it("a chat with no client and no provider throws instead of looking empty", () => {
    quiet(() =>
      expect(() => render(<WaypointChat />)).toThrow(/A client is required/),
    );
  });
  it("a chat under a provider with no client throws", () => {
    quiet(() =>
      expect(() =>
        render(
          <WaypointProvider client={undefined as never}>
            <WaypointChat />
          </WaypointProvider>,
        ),
      ).toThrow(),
    );
  });
});

const hooks: [string, (client?: WaypointClient) => unknown][] = [
  ["useWaypointSnapshot", (client) => useWaypointSnapshot(client)],
  [
    "useWaypointSelector",
    (client) => useWaypointSelector((s) => s.conversationId, Object.is, client),
  ],
  ["useWaypointMessage", (client) => useWaypointMessage("message-a", client)],
  ["useConversation", (client) => useConversation(client)],
  ["useComposer", (client) => useComposer(client)],
  ["usePlan", (client) => usePlan(client)],
  ["useFlows", (client) => useFlows(client)],
  ["usePlanView", (client) => usePlanView(client)],
  ["useBlockReply", (client) => useBlockReply(client)],
];

describe("the headless hooks", () => {
  it.each(hooks)("%s reads the client passed to it", async (_name, hook) => {
    const own = await clientFor("own");
    const used = watch(own);
    renderHook(() => hook(own));
    expect(used).toHaveBeenCalled();
  });
  it.each(hooks)("%s reads the provider's client", async (_name, hook) => {
    const provided = await clientFor("provided");
    const used = watch(provided);
    renderHook(() => hook(), { wrapper: inProvider(provided) });
    expect(used).toHaveBeenCalled();
  });
  it.each(hooks)(
    "%s prefers its argument over the provider",
    async (_name, hook) => {
      const own = await clientFor("own");
      const provided = await clientFor("provided");
      const ownUsed = watch(own);
      const providedUsed = watch(provided);
      renderHook(() => hook(own), { wrapper: inProvider(provided) });
      expect(ownUsed).toHaveBeenCalled();
      expect(providedUsed).not.toHaveBeenCalled();
    },
  );
  it.each(hooks)("%s throws without a client", (_name, hook) => {
    quiet(() =>
      expect(() => renderHook(() => hook())).toThrow(/A client is required/),
    );
  });
  it("useWaypointClient returns the provider's client", async () => {
    const provided = await clientFor("provided");
    const { result } = renderHook(() => useWaypointClient(), {
      wrapper: inProvider(provided),
    });
    expect(result.current).toBe(provided);
  });
  it("useWaypointClient throws outside a provider", () => {
    quiet(() =>
      expect(() => renderHook(() => useWaypointClient())).toThrow(
        /WaypointProvider is required/,
      ),
    );
  });
});

describe("the components that need a provider", () => {
  const stubSession = {
    subscribe: () => () => {},
    getSnapshot: () => ({ pending: false, fields: {} }),
  };
  const components: [string, () => ReactElement][] = [
    ["ConversationRail", () => <ConversationRail conversations={[]} />],
    [
      "FormFillFields",
      () => (
        <FormFillFields
          session={stubSession as never}
          onRegenerate={() => {}}
        />
      ),
    ],
    [
      "FormFillPopup",
      () => (
        <FormFillPopup session={stubSession as never} open onClose={() => {}} />
      ),
    ],
    [
      "Widget",
      () => (
        <Widget
          block={{
            type: "notice",
            id: "block-a",
            fallback: "Notice",
            body: {},
          }}
          onReply={() => {}}
          disabled={false}
        />
      ),
    ],
    ["PlanDiagram", () => <PlanDiagram record={{} as never} />],
    [
      "RecoveryPanel",
      () => <RecoveryPanel view={{} as never} onPress={() => {}} />,
    ],
  ];
  it.each(components)("%s throws outside a provider", (_name, element) => {
    quiet(() =>
      expect(() => render(element())).toThrow(/WaypointProvider is required/),
    );
  });
});

describe("the testing helper", () => {
  it("renderWithWaypoint supplies the chat's client", async () => {
    const supplied = await clientFor("supplied");
    const used = watch(supplied);
    renderWithWaypoint(<WaypointChat />, { client: supplied });
    expect(used).toHaveBeenCalled();
  });
  it("a client on the element wins over renderWithWaypoint's", async () => {
    const supplied = await clientFor("supplied");
    const own = await clientFor("own");
    const suppliedUsed = watch(supplied);
    const ownUsed = watch(own);
    renderWithWaypoint(<WaypointChat client={own} />, { client: supplied });
    expect(ownUsed).toHaveBeenCalled();
    expect(suppliedUsed).not.toHaveBeenCalled();
  });
  it("renderWithWaypoint without a client throws", () => {
    quiet(() =>
      expect(() =>
        renderWithWaypoint(<WaypointChat />, { client: undefined as never }),
      ).toThrow(),
    );
  });
});

describe("a server render", () => {
  it("a server render takes the provider's client", async () => {
    const provided = await clientFor("provided");
    const html = renderToString(
      <WaypointProvider client={provided}>
        <WaypointChat />
      </WaypointProvider>,
    );
    expect(html).toContain('data-part="transcript"');
  });
  it("a server render with no client throws", () => {
    expect(() => renderToString(<WaypointChat />)).toThrow(
      /A client is required/,
    );
  });
});
