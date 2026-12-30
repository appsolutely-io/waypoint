// @vitest-environment jsdom
import { StrictMode, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { afterEach, describe, expect, it } from "vitest";
import type { PlanIntentReply } from "../../src/protocol/generated";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  createWaypointClient,
  type WaypointClient,
} from "../../src/core/client";
import { type DrawerProps, WaypointChat } from "../../src/react/index";
import { recoveryEnglish } from "../../src/react/recovery-messages";
import { antdPrimitives } from "../../src/skin-antd/index";
import { config } from "../support/client";
import { presentationRecord } from "../support/plan-presentation";
import { acceptedReadback, protectedHost, until } from "../support/protected";

const clients: WaypointClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.dispose();
});

function awaiting(id: string) {
  const record = presentationRecord();
  record.id = record.plan.id = record.confirmation!.planId = id;
  record.confirmation!.token = `review-${id}`;
  record.confirmation!.actionLabel = `Apply ${id}`;
  return record;
}
// A host drawer in a portal inside the chat that names no aria-modal.
function PortalDrawer({
  open,
  label,
  children,
  focusInto,
  restoreFocus,
}: DrawerProps) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!open || !element) return;
    focusInto?.(element);
    return () => restoreFocus?.(element);
  }, [open, focusInto, restoreFocus]);
  return open
    ? createPortal(
        <div ref={box} role="dialog" aria-label={label} tabIndex={-1}>
          {children}
        </div>,
        document.querySelector(".waypoint")!,
      )
    : null;
}
const composer = () =>
  screen.getByLabelText("Message", { selector: "textarea" });
const transcript = () =>
  screen.getByLabelText("Messages", { selector: '[role="region"]' });
const focus = (element: HTMLElement) => {
  act(() => element.focus());
  expect(document.activeElement).toBe(element);
};
const apply = (id = "first") =>
  waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>(
      '[data-confirmation] [data-action="confirm"]',
    );
    if (!button) throw new Error("Waiting for the confirmation control");
    expect(button.textContent).toBe(`Apply ${id}`);
    return button;
  });

describe.each([
  ["neutral", {}],
  ["antd", { primitives: antdPrimitives }],
] as const)("focus in the plan panel (%s)", (name, skin) => {
  async function open(options = config(), mode = "usable", strict = false) {
    const client = createWaypointClient(options);
    clients.push(client);
    await client.ready;
    const chat = (owner: WaypointClient) => (
      <WaypointChat
        client={owner}
        {...skin}
        slots={
          mode === "usable"
            ? undefined
            : {
                composer: ({ children }) =>
                  mode === "absent" ? null : (
                    <fieldset
                      hidden={mode === "hidden"}
                      disabled={mode === "disabled"}
                    >
                      {children}
                    </fieldset>
                  ),
              }
        }
      />
    );
    client.setPlan(awaiting("first"));
    const view = render(chat(client), {
      wrapper: strict ? StrictMode : undefined,
    });
    const confirm = await apply();
    expect(document.activeElement).toBe(document.body);
    focus(confirm);
    return {
      client,
      confirm,
      replace: (next: WaypointClient) => view.rerender(chat(next)),
    };
  }

  it("leaves focus alone when the transcript cannot take it", async () => {
    const { client } = await open();
    const messages = transcript();
    messages.hidden = true;
    act(() => client.setPlan(awaiting("second")));
    await apply("second");
    expect(document.activeElement).toBe(document.body);
    messages.hidden = false;
    act(() => client.setPlan(awaiting("third")));
    await apply("third");
    expect(document.activeElement).toBe(document.body);
  });

  it.each(["none", "blank", "  ", "Connection lost"])(
    "skips a zero-height transcript on replacement (conversation problem: %s)",
    async (problem) => {
      const { client } = await open();
      const messages = transcript();
      const alert = screen.getByRole("alert");
      if (problem === "blank") alert.append(document.createElement("span"));
      else if (problem !== "none") alert.textContent = problem;
      Object.defineProperty(messages, "checkVisibility", { value: () => true });
      expect(messages.getBoundingClientRect().height).toBe(0);
      act(() => client.setPlan(awaiting("second")));
      await apply("second");
      expect(document.activeElement).toBe(
        problem === "Connection lost" ? alert : document.body,
      );
    },
  );

  it("hands focus on inside a host's modal around the chat", async () => {
    const { client, confirm } = await open();
    const host = confirm.closest("body > div")!;
    host.setAttribute("role", "dialog");
    host.setAttribute("aria-modal", "true");
    act(() => client.setPlan(awaiting("second")));
    focus(await apply("second"));
    act(() => client.setPlan(awaiting("third")));
    await apply("third");
    expect(document.activeElement).toBe(transcript());
  });

  it.each(["usable", "absent", "disabled", "hidden"])(
    "a different plan hands focus to this chat with composer %s",
    async (mode) => {
      const { client } = await open(
        config(),
        mode,
        mode === "usable" && name === "neutral",
      );
      act(() => client.setPlan(awaiting("second")));
      await apply("second");
      expect(document.activeElement).toBe(transcript());
    },
  );

  it("a read that clears the plan in the same conversation uses the transcript", async () => {
    const { client } = await open();
    await act(async () => {
      await client.switchConversation(client.getSnapshot().conversationId);
    });
    expect(document.querySelector("[data-plan]")).toBeNull();
    expect(document.activeElement).toBe(transcript());
  });

  it("a pressed confirmation that gives way to Stop uses the transcript", async () => {
    const base = config();
    const record = awaiting("first");
    const { confirm } = await open({
      ...base,
      plans: {
        read: async () => ({ ...record, state: "running" }),
        heartbeat: async () => {},
        request: async () => {},
      },
    });
    fireEvent.click(confirm);
    await screen.findByText("Stop", { selector: "button, button span" });
    expect(confirm.isConnected).toBe(false);
    expect(document.activeElement).toBe(transcript());
  });

  it("Stop stays focused until the run ends", async () => {
    const { client } = await open();
    const running = { ...awaiting("first"), state: "running" as const };
    act(() => client.setPlan(running));
    const stop = await screen.findByRole("button", { name: "Stop" });
    focus(stop);
    fireEvent.click(stop);
    expect(document.activeElement).toBe(stop);
    act(() => client.setPlan({ ...running, state: "completed" }));
    expect(stop.isConnected).toBe(false);
    expect(document.activeElement).toBe(transcript());
  });

  it.each(["first", "second"])(
    "an expanded review removed by plan %s uses the heading only within its own plan",
    async (id) => {
      const { client } = await open();
      const long = awaiting("first");
      long.confirmation!.items = Array.from({ length: 12 }, (_, index) => ({
        label: `Edit ${index}`,
        after: "new",
      }));
      act(() => client.setPlan(long));
      const toggle = document.querySelector<HTMLButtonElement>(
        "[data-confirmation] [aria-expanded]",
      )!;
      focus(toggle);
      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      act(() => client.setPlan(awaiting(id)));
      await apply(id);
      expect(toggle.isConnected).toBe(false);
      expect(document.activeElement).toBe(
        id === "first"
          ? document.querySelector("[data-confirmation] h3")
          : transcript(),
      );
    },
  );

  it.each(["conversation", "client"])(
    "a different %s keeps the replacement handoff",
    async (kind) => {
      const { client, replace } = await open();
      if (kind === "conversation") {
        await act(async () => {
          await client.switchConversation("another");
        });
      } else {
        const next = createWaypointClient(config());
        clients.push(next);
        await act(() => next.ready);
        next.setPlan(awaiting("second"));
        replace(next);
      }
      expect(document.activeElement).toBe(composer());
    },
  );

  it.each([true, false])(
    "keeps a disabled control until removal (re-enabled: %s)",
    async (enable) => {
      const { client, confirm } = await open();
      confirm.disabled = true;
      act(() => client.setPlan(awaiting("first")));
      expect(confirm.isConnected).toBe(true);
      expect(document.activeElement).toBe(confirm);
      if (enable) {
        confirm.disabled = false;
        act(() => client.setPlan(awaiting("first")));
        expect(document.activeElement).toBe(confirm);
      }
      act(() => client.setPlan(awaiting("second")));
      await apply("second");
      expect(document.activeElement).toBe(transcript());
    },
  );

  it("does not reclaim focus after a deliberate blur", async () => {
    const { client, confirm } = await open();
    await act(async () => {
      confirm.blur();
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(document.body);
    act(() => client.setPlan(awaiting("second")));
    await apply("second");
    expect(document.activeElement).toBe(document.body);
  });

  it("a new confirmation keeps Apply and a missing record uses the heading", async () => {
    const { client, confirm: earlier } = await open();
    const changed = awaiting("first");
    changed.confirmation!.token = "different";
    act(() => client.setPlan(changed));
    expect(document.activeElement).toBe(earlier);
    act(() => client.setPlan({ ...changed, confirmation: undefined }));
    expect(document.activeElement).toBe(
      document.querySelector("[data-confirmation] h3"),
    );
  });

  it("a replacement leaves a host control and another chat alone", async () => {
    const { client } = await open();
    const own = transcript();
    const other = createWaypointClient(config());
    clients.push(other);
    await act(() => other.ready);
    const host = render(
      <>
        <button>Outside</button>
        <WaypointChat client={other} {...skin} />
      </>,
    );
    const outside = screen.getByRole("button", { name: "Outside" });
    focus(outside);
    act(() => client.setPlan(awaiting("second")));
    expect(document.activeElement).toBe(outside);
    const message = within(host.container).getByRole("textbox", {
      name: "Message",
    });
    focus(message);
    act(() => client.setPlan(awaiting("third")));
    expect(document.activeElement).toBe(message);
    focus(await apply("third"));
    act(() => client.setPlan(awaiting("fourth")));
    expect(document.activeElement).toBe(own);
  });

  async function focusLeave() {
    const leave = (
      await screen.findByText(recoveryEnglish["chat.recovery.leave"], {
        selector: "button, button span",
      })
    ).closest("button")!;
    focus(leave);
    return leave;
  }

  it("lets the recovery panel restore its heading after a status check", async () => {
    const host = await protectedHost();
    try {
      const record = await acceptedReadback(host);
      let offline = true;
      const client = await host.open({
        intent: async (request) => {
          if (offline) throw new Error("offline");
          return (
            await host.post(`/plans/${request.planId}/safety-control`, request)
          ).body as PlanIntentReply;
        },
      });
      clients.push(client);
      client.setPlan(record);
      render(<WaypointChat client={client} {...skin} />);
      fireEvent.click(await focusLeave());
      const status = await waitFor(() => {
        const button = document.querySelector(
          '[data-plan] [data-action="status"]',
        );
        expect(document.activeElement).toBe(button);
        return button!;
      });
      offline = false;
      fireEvent.click(status);
      await waitFor(() => expect(status.isConnected).toBe(false));
      expect(document.activeElement).toBe(
        document.querySelector("[data-plan] h3[id$='-recovery']"),
      );
    } finally {
      await host.close();
    }
  });

  it.each(["before", "after"])(
    "replacing the panel %s Leave succeeds only moves focus if Leave still owns it",
    async (when) => {
      const host = await protectedHost();
      try {
        const record = await acceptedReadback(host);
        const client = await host.open();
        clients.push(client);
        client.setPlan(record);
        render(<WaypointChat client={client} {...skin} />);
        const leave = await focusLeave();
        if (when === "after") {
          fireEvent.click(leave);
          await screen.findByText(recoveryEnglish["chat.recovery.leftKnown"], {
            selector: "h3",
          });
          expect(leave.isConnected).toBe(false);
          expect(document.activeElement).toBe(document.body);
        }
        const next = awaiting("second");
        next.confirmation!.conversationId = host.conversation;
        act(() => client.setPlan(next));
        await apply("second");
        expect(leave.isConnected).toBe(false);
        expect(document.activeElement).toBe(
          when === "after" ? document.body : transcript(),
        );
      } finally {
        await host.close();
      }
    },
  );

  it("leaves the return to a host drawer without aria-modal", async () => {
    const host = await protectedHost();
    try {
      const record = await acceptedReadback(host);
      const client = await host.open();
      clients.push(client);
      client.setPlan(record);
      await until(() => !("disabled" in client.keepChangesReview()));
      render(
        <WaypointChat
          client={client}
          primitives={{
            ...(name === "antd" ? antdPrimitives : {}),
            drawer: PortalDrawer,
          }}
        />,
      );
      const keep = (
        await screen.findByText(recoveryEnglish["chat.recovery.keepChanges"], {
          selector: "button, button span",
        })
      ).closest("button")!;
      focus(keep);
      fireEvent.click(keep);
      const cancel = await waitFor(() =>
        screen
          .getByText("Cancel", {
            selector: '[role="dialog"] button, [role="dialog"] button span',
          })
          .closest("button")!,
      );
      focus(cancel);
      fireEvent.click(cancel);
      await waitFor(() => expect(cancel.isConnected).toBe(false));
      await waitFor(() => expect(document.activeElement).toBe(keep));
    } finally {
      await host.close();
    }
  });

  it("leaves the former drawer's return to the transcript intact", async () => {
    const host = await protectedHost();
    try {
      const record = await acceptedReadback(host);
      const client = await host.open();
      clients.push(client);
      client.setPlan(record);
      await until(() => !("disabled" in client.keepChangesReview()));
      render(<WaypointChat client={client} {...skin} />);
      const keep = (
        await screen.findByText(recoveryEnglish["chat.recovery.keepChanges"], {
          selector: "button, button span",
        })
      ).closest("button")!;
      const openReview = async () => {
        focus(keep);
        fireEvent.click(keep);
        return waitFor(() => {
          const cancel = screen
            .getByText("Cancel", {
              selector: '[role="dialog"] button, [role="dialog"] button span',
            })
            .closest("button")!;
          focus(cancel);
          return cancel;
        });
      };
      const cancel = await openReview();
      fireEvent.click(cancel);
      await waitFor(() => expect(document.activeElement).toBe(keep));
      await openReview();
      const next = awaiting("second");
      next.confirmation!.conversationId = host.conversation;
      await act(() => client.setPlan(next));
      await apply("second");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(transcript());
    } finally {
      await host.close();
    }
  });
});
