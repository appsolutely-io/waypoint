// @vitest-environment jsdom
// What the form popup says about a request its replaced client had under
// way: the alert stays until the next send, the close or the next
// replacement. A form with nothing under way says nothing.
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { WaypointProvider } from "../../src/react/index";
import { FormFillPopup } from "../../src/react/form-fill";
import "../../src/react/form-extras";
import { createFormSession } from "../../src/core/form-session";
import {
  createWaypointClient,
  type WaypointClient,
} from "../../src/core/client";
import type { DrawerProps } from "../../src/react/ui";
import { config } from "../support/client";

vi.setConfig({ testTimeout: 30_000 });
const FAILED = "The request could not be completed.";
const opened: WaypointClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of opened.splice(0)) client.dispose();
});

/** A form client whose next read waits, and can then load or fail. */
function formClient({ loading = false, accepts = false } = {}) {
  const base = config();
  let land = () => {};
  let fail = () => {};
  const gate = loading
    ? new Promise<void>((resolve, reject) => {
        land = resolve;
        fail = () => reject(new Error("unavailable"));
      })
    : undefined;
  let reads = 0;
  const client = createWaypointClient({
    ...base,
    accountId: `account-${Math.random()}`,
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.1",
        capabilities: ["form-fill"],
      }),
      send: (reply) =>
        accepts
          ? Promise.resolve({ id: reply.clientReplyId })
          : new Promise(() => {}),
      read: async (id) => {
        if (reads++ === 0) await gate;
        return {
          protocol: "1.1",
          id,
          title: "Form",
          messages: [],
          mode: "form-fill",
          subject: {
            key: "item",
            resource: "items",
            label: "Item",
            route: "/items",
            state: "pending",
          },
        };
      },
    },
  });
  opened.push(client);
  return { client, land: () => land(), fail: () => fail() };
}
const loaded = async (accepts = false) => {
  const made = formClient({ accepts });
  await made.client.ready;
  return made.client;
};
const step = (run: () => unknown = () => {}) =>
  act(async () => {
    await run();
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
const alert = () => document.querySelector('[role="alert"]')?.textContent;
const message = () => document.querySelector("textarea")!;
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (element) => element.textContent === name,
  )!;
const type = (text: string) =>
  step(() => fireEvent.change(message(), { target: { value: text } }));
const send = () => step(() => fireEvent.click(button("Generate draft")));

/** A host's drawer that hides its content instead of removing it. */
const HidingDrawer = ({ open, children }: DrawerProps) => (
  <div role="dialog" hidden={!open}>
    {children}
  </div>
);

/** The popup under A, and what shows it under another client. */
async function popup(client: WaypointClient, primitives = {}) {
  let request = 0;
  const session = createFormSession({
    fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
    ids: () => `fill-${++request}`,
  });
  const tree = (shown: WaypointClient, open = true) => (
    <WaypointProvider client={shown} primitives={primitives}>
      <FormFillPopup session={session} open={open} onClose={() => {}} />
    </WaypointProvider>
  );
  const view = render(tree(client));
  await step();
  await type("private");
  return {
    session,
    show: (next: WaypointClient, open?: boolean) =>
      step(() => view.rerender(tree(next, open))),
  };
}

it("a request the host ended before the client was replaced is not said to have failed", async () => {
  const form = await popup(await loaded(true));
  await send();
  expect(form.session.getSnapshot().pending).toBe(true);
  act(() => form.session.failRequest("fill-1"));
  await form.show(await loaded());
  expect(alert()).toBeUndefined();
});

it("an interrupted request is still said to have failed once the next client's first read lands", async () => {
  const form = await popup(await loaded());
  await send();
  const B = formClient({ loading: true });
  await form.show(B.client);
  expect(alert()).toBe(FAILED);
  await step(B.land);
  expect(B.client.getSnapshot().conversation).toBeDefined();
  expect(alert()).toBe(FAILED);
  expect(message().value).toBe("");
});

it("the same alert stays when that read fails, and when a later one lands", async () => {
  const form = await popup(await loaded());
  await send();
  const B = formClient({ loading: true });
  await form.show(B.client);
  await step(B.fail);
  expect(alert()).toBe(FAILED);
  await step(() => B.client.refresh());
  expect(B.client.getSnapshot().conversation).toBeDefined();
  expect(alert()).toBe(FAILED);
});

it("the alert under a loaded client ends with the next send", async () => {
  const form = await popup(await loaded());
  await send();
  await form.show(await loaded());
  expect(alert()).toBe(FAILED);
  await type("again");
  expect(alert()).toBe(FAILED);
  await send();
  expect(alert()).toBeUndefined();
});

it.each([
  ["stock", {}],
  ["content kept", { drawer: HidingDrawer }],
])("the alert ends when the form is closed (%s)", async (_, primitives) => {
  const form = await popup(await loaded(), primitives);
  await send();
  const B = await loaded();
  await form.show(B);
  expect(alert()).toBe(FAILED);
  await form.show(B, false);
  await form.show(B, true);
  expect(alert()).toBeUndefined();
});

it("the alert ends when A returns, and A's next read does not bring it back", async () => {
  const A = await loaded();
  const form = await popup(A);
  await send();
  const B = formClient({ loading: true });
  await form.show(B.client);
  await step(B.land);
  expect(alert()).toBe(FAILED);
  await form.show(A);
  expect(alert()).toBeUndefined();
  await step(() => A.refresh());
  expect(alert()).toBeUndefined();
});

it("a form with no request under way says nothing before or after the next client's read", async () => {
  const form = await popup(await loaded());
  const B = formClient({ loading: true });
  await form.show(B.client);
  expect(alert()).toBeUndefined();
  await step(B.land);
  expect(alert()).toBeUndefined();
});
