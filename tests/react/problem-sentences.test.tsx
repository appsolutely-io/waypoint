// @vitest-environment jsdom
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PlanRecord, Problem } from "../../src/protocol/generated";
import samples from "../protocol/samples.json";
import { config, deferred, flush } from "../support/client";
import type { ClientConfig, WaypointClient } from "../../src/core/client";

const RETRYABLE = "Something went wrong for a moment. Try again.";
const clients: WaypointClient[] = [];
const load = async () => {
  vi.resetModules();
  return {
    ...(await import("../../src/react/index")),
    ...(await import("../../src/core/client")),
  };
};
afterEach(async () => {
  cleanup();
  for (const client of clients.splice(0)) client.dispose();
  await vi.dynamicImportSettled();
  vi.doUnmock("../../src/core/on-demand");
});
const alert = () => document.querySelector<HTMLElement>('main [role="alert"]')!;

for (const [locale, sentence] of [
  ["en", RETRYABLE],
  ["zh-CN", "刚才出了点问题，请重试。"],
] as const) {
  it(`${locale}: the first problem immediately has its specific sentence`, async () => {
    const { WaypointChat, createWaypointClient } = await load();
    const client = createWaypointClient(config());
    clients.push(client);
    await client.ready;
    client.report({ code: "retryable", id: "one" });
    render(<WaypointChat client={client} locale={locale} />);
    expect(alert().textContent).toContain(sentence);
    act(() => client.report({ code: "retryable", id: "two" }));
    expect(alert().textContent).toContain(sentence);
  });

  it(`${locale}: a restored failed row has its specific sentence without a conversation problem`, async () => {
    const { WaypointChat, createWaypointClient } = await load();
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    const at = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    const record = JSON.stringify({
      revision: 1,
      draft: "",
      pending: [
        {
          id: "row",
          content: "Not sent",
          failure: { code: "retryable", id: "row" },
          open: [],
          attachments: [],
        },
      ],
    });
    const client = createWaypointClient({
      ...config(),
      storage: {
        get: async (key: string) => {
          await held;
          return key === at ? record : null;
        },
        set: () => {},
        remove: () => {},
      },
    });
    clients.push(client);
    render(<WaypointChat client={client} locale={locale} />);
    await act(async () => {
      release();
      await client.ready;
      await flush();
    });
    expect(client.getSnapshot().problem).toBeFalsy();
    expect(screen.getByText(sentence)).toBeTruthy();
  });
}

for (const [locale, name] of [
  ["en", "Refresh"],
  ["zh-CN", "刷新"],
] as const)
  it(`Refresh has its name on the first problem (${locale})`, async () => {
    const { WaypointChat, createWaypointClient } = await load();
    const client = createWaypointClient(config());
    clients.push(client);
    await client.ready;
    client.report({ code: "replaced", id: "one" });
    render(<WaypointChat client={client} locale={locale} />);
    const button = alert().querySelector("button")!;
    expect(button.textContent).toBe(name);
  });

for (const skin of ["default", "antd"] as const)
  it.each(["retry", "composer", "outside", "no-composer"] as const)(
    `a successful repeated action removes the load problem and keeps focus (${skin}, %s)`,
    async (focused) => {
      vi.doMock("../../src/core/on-demand", () => {
        throw new Error("Actions unavailable");
      });
      const { WaypointChat } = await load();
      const { harness } = await import("../support/reply-version");
      const h = await harness();
      clients.push(h.client);
      const primitives =
        skin === "antd" ? (await import("../../src/skin-antd")).antdSkin : {};
      const { ConfigProvider } = await import("antd");
      render(
        <ConfigProvider theme={{ token: { colorBorder: "#767676" } }}>
          <button>Outside</button>
          <WaypointChat
            client={h.client}
            {...primitives}
            slots={
              focused === "no-composer" ? { composer: () => null } : undefined
            }
          />
        </ConfigProvider>,
      );
      await act(async () => h.client.selectVersion("a", 1));
      const problemRow = within(alert()).getByText(RETRYABLE);
      expect(problemRow.textContent).toContain(RETRYABLE);
      const retry = within(problemRow).getByRole("button", { name: "Retry" });
      const destination =
        focused === "no-composer"
          ? document.querySelector<HTMLElement>(".wp-transcript")!
          : screen.getByRole("textbox", { name: "Message" });
      const target =
        focused === "retry" || focused === "no-composer"
          ? retry
          : focused === "composer"
            ? destination
            : screen.getByRole("button", { name: "Outside" });
      act(() => {
        retry.focus();
        target.focus();
      });
      expect(document.activeElement).toBe(target);
      expect(h.select).not.toHaveBeenCalled();
      vi.doMock("../../src/core/on-demand", () =>
        vi.importActual("../../src/core/on-demand"),
      );
      await act(async () => h.client.selectVersion("a", 1));
      expect(h.select).toHaveBeenCalledTimes(1);
      expect(h.shown().content).toBe("History 1");
      expect(document.body.contains(problemRow)).toBe(false);
      expect(alert().textContent).toBe("");
      expect(screen.queryByText(RETRYABLE)).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(document.activeElement).toBe(
        focused === "retry" || focused === "no-composer" ? destination : target,
      );
    },
  );

async function refusedConfirmation(failRead = false) {
  const { WaypointChat, createWaypointClient } = await load();
  const base = config();
  const readStarted = deferred<void>();
  const readReply = deferred<void>();
  let refused = false;
  let listener!: Parameters<ClientConfig["transport"]["subscribe"]>[1];
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      subscribe: (_id, next) => {
        listener = next;
        return () => {};
      },
      read: async (...args) => {
        if (refused) {
          readStarted.resolve();
          await readReply.promise;
          if (failRead) throw { code: "unavailable" };
        }
        return base.transport.read(...args);
      },
      send: async () => {
        refused = true;
        throw { code: "refused", id: "r", confirmation: { reason: "missing" } };
      },
    },
  });
  clients.push(client);
  await client.ready;
  const plan = structuredClone(samples.PlanRecord) as PlanRecord;
  plan.state = "awaiting-confirmation";
  plan.confirmation = {
    ...(structuredClone(samples.ConfirmationRecord) as NonNullable<
      PlanRecord["confirmation"]
    >),
    expiresAt: new Date(base.platform.clock.now() + 600_000).toISOString(),
  };
  client.setPlan(plan);
  render(<WaypointChat client={client} />);
  const confirm = await waitFor(() => {
    const button = document.querySelector<HTMLElement>(
      '[data-confirmation] [data-action="confirm"]',
    );
    expect(button).not.toBeNull();
    return button!;
  });
  await act(async () => {
    confirm.click();
    await readStarted.promise;
  });
  expect(client.getSnapshot().problem?.confirmation?.reason).toBe("missing");
  return {
    client,
    tell: (problem: Problem) =>
      act(async () => {
        listener({
          type: "frame",
          frame: { type: "problem", protocol: "1.0", sequence: 1, problem },
        });
        await flush();
      }),
    endRead: () =>
      act(async () => {
        readReply.resolve();
        await flush();
      }),
    statuses: () =>
      [...document.querySelectorAll('[data-confirmation] [role="status"]')].map(
        (element) => element.textContent,
      ),
  };
}

it("a refused confirmation immediately says why it was refused", async () => {
  const { endRead, statuses } = await refusedConfirmation();
  try {
    expect(statuses()).toContain("The site refused this request.");
  } finally {
    await endRead();
  }
});

it("a repeated refusal shows its reason again after the conversation read fails", async () => {
  const { client, tell, endRead, statuses } = await refusedConfirmation(true);
  const problem = client.getSnapshot().problem!;
  await endRead();
  expect(client.getSnapshot().problem?.code).toBe("unavailable");
  expect(statuses()).not.toContain("The site refused this request.");
  await tell(structuredClone(problem));
  expect(client.getSnapshot().problem).toEqual(problem);
  expect(statuses()).toContain("The site refused this request.");
});

it("a refused confirmation keeps its reason when the stream repeats the problem", async () => {
  const { client, tell, endRead, statuses } = await refusedConfirmation();
  const problem = client.getSnapshot().problem!;
  try {
    await tell(structuredClone(problem));
    expect(client.getSnapshot().problem).not.toBe(problem);
  } finally {
    await endRead();
  }
  expect(client.getSnapshot().problem).toEqual(problem);
  expect(client.getSnapshot().confirmationRefusal).toMatchObject({
    problemId: problem.id,
  });
  expect(statuses()).toContain("The site refused this request.");
});
