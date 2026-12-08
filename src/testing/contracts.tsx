import { createFormSession } from "../core/form-session";
import { FormFillFields } from "../react/form-fill";
import { createElement, type ReactElement } from "react";
import {
  render,
  fireEvent,
  act,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import {
  WaypointChat,
  WaypointProvider,
  Widget,
  type WaypointProviderProps,
} from "../react/ui";
import type { Block } from "../protocol/generated";
import {
  createWaypointClient,
  type TransportPort,
  type WaypointClient,
} from "../core/client";
import { createScriptedTransport, createTestPlatform } from "./transport";
// The keyboard contract waits out its window on the timer the environment
// had when this module loaded, so a suite that fakes timers afterwards does
// not stop the window from ending.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realWait = (ms: number) =>
  new Promise<void>((resolve) => realSetTimeout(resolve, ms));
const realNow = performance.now.bind(performance);
// What a contract sets up, torn down in reverse order when it ends. Every
// step runs even if an earlier one throws. When the contract itself failed,
// its own error is the one reported and teardown errors are dropped, so a
// skin that also throws on unmount cannot hide the failure; otherwise the
// first teardown error is rethrown.
// A contract renders into a container of its own and removes only that: a
// runner that gives up on a slow contract moves on while its body is still
// running, so its teardown must not reach the render of the next test.
function createScope() {
  const teardown: (() => void)[] = [];
  return {
    client(options: Parameters<typeof createWaypointClient>[0]) {
      const client = createWaypointClient(options);
      teardown.push(() => client.dispose());
      return client;
    },
    render(element: ReactElement): RenderResult {
      const container = document.body.appendChild(
        document.createElement("div"),
      );
      teardown.push(() => container.remove());
      const view = render(element, { container });
      teardown.push(() => view.unmount());
      return view;
    },
    defer(step: () => void): void {
      teardown.push(step);
    },
    close(contractFailed = false): void {
      const failures: unknown[] = [];
      for (const step of teardown.splice(0).reverse()) {
        try {
          step();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length && !contractFailed) throw failures[0];
    },
  };
}
export type Skin = Partial<Omit<WaypointProviderProps, "client" | "children">>;
function withWaypoint(
  element: ReactElement,
  client: WaypointClient,
  skin?: Skin,
): ReactElement {
  return createElement(WaypointProvider, { client, ...skin }, element);
}
export function renderWithWaypoint(
  element: ReactElement,
  options: { client: WaypointClient; skin?: Skin },
): RenderResult {
  return render(withWaypoint(element, options.client, options.skin));
}
export interface ContractAssertions {
  equal(actual: unknown, expected: unknown): void;
  ok(value: unknown): void;
}
export interface ContractSuite {
  test(name: string, run: () => Promise<void>): void;
  assert: ContractAssertions;
}
/**
 * Checks the composer's keyboard behaviour with the given skin: Shift+Enter
 * keeps the draft, and Enter sends the draft then in the field once and
 * clears it. A send can come late, so after Shift+Enter it checks that
 * nothing is sent within about 100 ms, and after Enter that no other
 * delivery follows within about 100 ms. The text sent on Enter differs from
 * the text present at Shift+Enter, so a late Shift+Enter send is told apart.
 *
 * The window runs on the real `setTimeout` captured when this module loads,
 * so a suite that fakes timers or `Date` after importing it still reaches
 * the end of the window. Enter has 1 s to send, and all waiting together is
 * capped at 2 s, so the contract fails with its own message well before a
 * runner's default 5 s timeout. It unmounts only its own render.
 */
const ENTER_SEND_MS = 1000;
const WAIT_BUDGET_MS = 2000;
export function defineSkinContract(
  suite: ContractSuite,
  skin: Skin = {},
): void {
  suite.test("composer, keyboard and accessibility contract", async () => {
    const fixture = createScriptedTransport();
    // Every message the composer hands to the transport, in order, so the
    // contract sees what was sent rather than only the cleared draft.
    const sent: string[] = [];
    const transport: TransportPort = {
      ...fixture.transport,
      send: (reply, ...rest) => {
        if (reply.kind === "message") sent.push(reply.content);
        return fixture.transport.send(reply, ...rest);
      },
    };
    const scope = createScope();
    try {
      const client = scope.client({
        accountId: "test-account",
        conversationId: "test-conversation",
        platform: createTestPlatform(),
        transport,
      });
      await client.ready;
      // A send can arrive after a delay of the skin's own, so the outcome
      // has to hold for a while, not only once the event loop turns. Time is
      // read from the clock captured at load, so a suite that fakes Date or
      // timers still reaches the end of each window.
      let waited = 0;
      const wait = async () => {
        if (waited > WAIT_BUDGET_MS)
          throw new Error(
            `keyboard contract: waiting took more than ${WAIT_BUDGET_MS} ms in total`,
          );
        const start = realNow();
        await act(() => realWait(10));
        waited += realNow() - start;
      };
      const holds = async (check: () => void) => {
        check();
        for (let count = 0; count < 10; count++) {
          await wait();
          check();
        }
      };
      const view = scope.render(
        createElement(WaypointChat, { client, ...skin }),
      );
      const field = view.getByRole("textbox", { name: "Message" });
      await act(async () => {
        fireEvent.change(field, { target: { value: "Keep" } });
      });
      await act(async () => {
        fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
      });
      await holds(() => {
        suite.assert.equal(client.getSnapshot().draft, "Keep");
        suite.assert.equal(sent, []);
      });
      await act(async () => {
        fireEvent.change(field, { target: { value: "Send" } });
      });
      await act(async () => {
        fireEvent.keyDown(field, { key: "Enter" });
      });
      const enterDeadline = realNow() + ENTER_SEND_MS;
      while (!sent.length && realNow() < enterDeadline) await wait();
      if (!sent.length)
        throw new Error(
          `keyboard contract: Enter sent nothing within ${ENTER_SEND_MS / 1000} s`,
        );
      await holds(() => {
        suite.assert.equal(sent, ["Send"]);
        suite.assert.equal(client.getSnapshot().draft, "");
      });
      suite.assert.ok(view.getByRole("alert"));
    } catch (error) {
      scope.close(true);
      throw error;
    }
    scope.close();
  });
}
export function defineOverrideContract(
  suite: ContractSuite,
  skin: Skin = {},
): void {
  suite.test("slot, provider and widget isolation contract", async () => {
    const fixture = createScriptedTransport();
    fixture.enqueue({
      content: "Fixture",
      blocks: [
        {
          type: "markdown",
          id: "widget-a",
          fallback: "Readable",
          body: { text: "Widget" },
        },
      ],
    });
    const scope = createScope();
    try {
      const client = scope.client({
        accountId: "test-account",
        conversationId: "test-conversation",
        platform: createTestPlatform(),
        transport: fixture.transport,
      });
      await client.ready;
      await client.setDraft("Start");
      await client.send();
      const view = scope.render(
        createElement(WaypointChat, { client, ...skin }),
      );
      await waitFor(() => {
        if (
          !view.container.querySelector(
            '[data-part="widgetFrame"] .wp-markdown',
          )
        )
          throw new Error("Markdown is not ready");
      });
      const snapshot = () => {
        const parts = new Map<string, string[]>();
        for (const part of view.container.querySelectorAll("[data-part]")) {
          const name = part.getAttribute("data-part")!;
          if (
            [
              "composer",
              "widgetFrame",
              "messageActions",
              "extraPanels",
            ].includes(name)
          )
            continue;
          const clone = part.cloneNode(true) as HTMLElement;
          for (const child of clone.querySelectorAll("[data-part]"))
            child.replaceChildren();
          const entries = parts.get(name) ?? [];
          entries.push(clone.outerHTML);
          parts.set(name, entries);
        }
        return [...parts];
      };
      const baseline = snapshot();
      view.rerender(
        createElement(WaypointChat, {
          client,
          ...skin,
          slots: {
            composer: () => createElement("span", null, "Custom composer"),
            messageActions: () => createElement("span", null, "Custom actions"),
            extraPanels: () => createElement("span", null, "Custom panel"),
          },
        }),
      );
      suite.assert.equal(snapshot(), baseline);
      suite.assert.ok(view.queryAllByText("Custom actions").length);
      suite.assert.ok(view.queryByText("Custom composer"));
      suite.assert.ok(view.queryByText("Custom panel"));
      view.rerender(
        createElement(WaypointChat, {
          client,
          ...skin,
          parts: {
            composer: () => createElement("span", null, "Custom composer"),
          },
        }),
      );
      suite.assert.equal(snapshot(), baseline);
      suite.assert.ok(view.queryByText("Custom composer"));
      view.rerender(
        createElement(WaypointChat, {
          client,
          ...skin,
          widgets: [
            {
              type: "markdown",
              render: () => createElement("span", null, "Custom markdown"),
            },
          ],
        }),
      );
      suite.assert.ok(view.queryByText("Custom markdown"));
      suite.assert.equal(snapshot(), baseline);
    } catch (error) {
      scope.close(true);
      throw error;
    }
    scope.close();
  });
}
export function defineWidgetContract(
  suite: ContractSuite,
  skin: Skin = {},
): void {
  const bodies: Record<string, unknown> = {
    markdown: { text: "**Readable**" },
    "form.fill": {
      requestId: "request-a",
      values: {
        title: {
          value: "Draft",
          validation: { status: "valid", messages: [] },
        },
      },
    },
    card: { title: "Card", blocks: [] },
    list: { items: ["Item"] },
    table: { columns: ["Title"], rows: [["Value"]] },
    form: { fields: [{ name: "title", label: "Title", required: true }] },
    choice: { mode: "single", options: ["One", "Two"] },
    buttons: { actions: [{ id: "accept", label: "Accept" }] },
    diff: { before: "Before", after: "After" },
    plan: { planId: "plan-a" },
    "route-link": { label: "View", route: "/items/a" },
    notice: { text: "Notice" },
  };
  for (const [type, body] of Object.entries(bodies))
    suite.test(`widget contract: ${type}`, async () => {
      const fixture = createScriptedTransport();
      const scope = createScope();
      try {
        const client = scope.client({
          accountId: "test-account",
          conversationId: "test-conversation",
          platform: createTestPlatform(),
          transport: fixture.transport,
        });
        await client.ready;
        const block = {
          type,
          id: "widget-a",
          fallback: "Readable",
          body,
        } as Block;
        const view = scope.render(
          withWaypoint(
            createElement(Widget, {
              block,
              disabled: false,
              onReply: () => {},
            }),
            client,
            skin,
          ),
        );
        suite.assert.ok(view.container.textContent);
      } catch (error) {
        scope.close(true);
        throw error;
      }
      scope.close();
    });
}
export function defineAccessibilityContract(
  suite: ContractSuite,
  skin: Skin = {},
): void {
  suite.test("failure announcement and direction contract", async () => {
    const fixture = createScriptedTransport();
    const scope = createScope();
    try {
      const client = scope.client({
        accountId: "test-account",
        conversationId: "test-conversation",
        platform: createTestPlatform(),
        transport: fixture.transport,
      });
      await client.ready;
      const view = scope.render(
        createElement(WaypointChat, { client, ...skin, dir: "rtl" }),
      );
      await act(async () => {
        client.report({ id: "failure-a", code: "refused" });
      });
      suite.assert.ok(view.getByRole("alert").textContent);
      suite.assert.equal(
        view.container.querySelector(".waypoint")?.getAttribute("dir"),
        "rtl",
      );
      const first = client.getSnapshot().announcement;
      await act(async () => {
        client.report({ id: "failure-a", code: "refused" });
      });
      suite.assert.equal(client.getSnapshot().announcement, first + 1);
    } catch (error) {
      scope.close(true);
      throw error;
    }
    scope.close();
  });
}
export function defineFormFillContract(
  suite: ContractSuite,
  skin: Skin = {},
): void {
  suite.test("form drafts and field adornment contract", async () => {
    const fixture = createScriptedTransport();
    const scope = createScope();
    try {
      const client = scope.client({
        accountId: "form-account",
        conversationId: "form-chat",
        platform: createTestPlatform(),
        transport: fixture.transport,
      });
      await client.ready;
      const session = createFormSession({
        fields: [
          { name: "title", label: "Title", tier: "low", value: "Draft" },
        ],
        ids: () => "form-contract",
      });
      scope.defer(() => session.dispose());
      const view = scope.render(
        withWaypoint(
          createElement(FormFillFields, { session, onRegenerate: () => {} }),
          client,
          skin,
        ),
      );
      const input = view.getByRole("textbox", { name: "Title" });
      act(() => {
        input.focus();
      });
      suite.assert.ok(view.getByRole("button", { name: "Regenerate Title" }));
      suite.assert.ok(
        view
          .getAllByRole("status")
          .some((status) => status.textContent === "Regenerate Title"),
      );
      fireEvent.change(input, { target: { value: "Edited" } });
      suite.assert.equal(session.getSnapshot().fields.title?.value, "Edited");
      const request = session.begin({ text: "Fill" });
      act(() => {
        session.receive({
          requestId: request.requestId,
          values: {
            title: {
              value: "Proposal",
              validation: { status: "valid", messages: [] },
            },
          },
        });
      });
      suite.assert.equal((input as HTMLInputElement).value, "Edited");
      fireEvent.click(await view.findByRole("button", { name: "Replace" }));
      suite.assert.equal((input as HTMLInputElement).value, "Proposal");
    } catch (error) {
      scope.close(true);
      throw error;
    }
    scope.close();
  });
}
