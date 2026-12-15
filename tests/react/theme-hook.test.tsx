// @vitest-environment jsdom
import {
  StrictMode,
  useContext,
  createContext,
  useEffect,
  useState,
} from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import type { ComponentProps, ReactNode } from "react";
import {
  WaypointChat,
  WaypointProvider,
  useComposer,
  useConversation,
} from "../../src/react/index";
import { useColorScheme, type ThemeTokensHook } from "../../src/react/ui";
import { lightTheme, darkTheme } from "../../src/tokens/index";
import { assistant, awaitedHost, flush, user } from "../support/awaited";

const HostTheme = createContext("#722ed1");
const PRIMARY = "#722ed1";
const CHANGED = "#245ad1";
function useHostTheme(): ReturnType<ThemeTokensHook> {
  const accent = useContext(HostTheme);
  const [scheme] = useState<"light" | "dark">("dark");
  return { tokens: { accent }, scheme };
}
function Probe() {
  const conversation = useConversation();
  const composer = useComposer();
  const scheme = useColorScheme();
  return (
    <output>
      {JSON.stringify({
        draft: composer.draft,
        conversation: conversation.conversation,
        scheme,
      })}
    </output>
  );
}
const opened: ReturnType<typeof awaitedHost>[] = [];
afterEach(() => {
  cleanup();
  for (const host of opened.splice(0)) host.client.dispose();
  vi.restoreAllMocks();
});
for (const strict of [false, true])
  for (const startsWithHook of [false, true])
    it(`a direct provider ${startsWithHook ? "removes and adds" : "adds and removes"} a theme hook, StrictMode=${strict}`, async () => {
      const errors = vi.spyOn(console, "error");
      const host = awaitedHost({
        messages: [user("u", "Question"), assistant("a", "Received text")],
      });
      opened.push(host);
      await host.ready();
      host.frame({
        type: "message.start",
        messageId: "live",
        role: "assistant",
      });
      host.frame({ type: "text.delta", messageId: "live", text: "Writing " });
      await host.client.setDraft("Unsent draft");
      const tree = (hook: boolean) => {
        const content = (
          <WaypointProvider
            client={host.client}
            useThemeTokens={hook ? useHostTheme : undefined}
          >
            <Probe />
          </WaypointProvider>
        );
        return strict ? <StrictMode>{content}</StrictMode> : content;
      };
      const view = render(tree(startsWithHook));
      const reads = host.log.reads;
      for (const hook of [!startsWithHook, startsWithHook, !startsWithHook]) {
        expect(
          () => view.rerender(tree(hook)),
          "changing hook presence must not crash",
        ).not.toThrow();
        await act(async () => {
          host.frame({ type: "text.delta", messageId: "live", text: "more " });
          await flush();
        });
        const shown = view.getByRole("status").textContent!;
        expect(shown).toContain("Unsent draft");
        expect(shown).toContain("Received text");
        expect(shown).toContain("Writing more");
        expect(shown).toContain(`"scheme":"${hook ? "dark" : "light"}"`);
        expect(host.log.reads).toBe(reads);
        expect(host.log.sends).toEqual([]);
      }
      expect(errors.mock.calls).toEqual([]);
    });

it("a fresh inline hook keeps its state and descendants mounted on every render", async () => {
  const host = awaitedHost();
  opened.push(host);
  await host.ready();
  const mounted = vi.fn();
  const unmounted = vi.fn();
  function Child() {
    const [text, setText] = useState("");
    useEffect(() => {
      mounted();
      return unmounted;
    }, []);
    return (
      <input
        aria-label="Local field"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
    );
  }
  const hookMounted = vi.fn();
  const hookUnmounted = vi.fn();
  const tree = (accent: string) => (
    <WaypointProvider
      client={host.client}
      useThemeTokens={() => {
        useEffect(() => {
          hookMounted();
          return hookUnmounted;
        }, []);
        return useHostTheme();
      }}
      theme={{ accent }}
    >
      <Child />
      <WaypointChat />
    </WaypointProvider>
  );
  const view = render(tree("#245ad1"));
  const child = view.getByRole("textbox", { name: "Local field" });
  const chat = view.container.querySelector(".waypoint");
  view.rerender(tree("#722ed1"));
  view.rerender(tree("#245ad1"));
  expect(view.getByRole("textbox", { name: "Local field" })).toBe(child);
  expect(view.container.querySelector(".waypoint")).toBe(chat);
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(hookMounted).toHaveBeenCalledTimes(1);
  expect(unmounted).not.toHaveBeenCalled();
  expect(hookUnmounted).not.toHaveBeenCalled();
});

for (const hooked of [false, true])
  it(`keeps descendants mounted and resolves live theme overrides, hook=${hooked}`, async () => {
    const host = awaitedHost();
    opened.push(host);
    await host.ready();
    const mounted = vi.fn();
    const unmounted = vi.fn();
    const seen: ComponentProps<
      NonNullable<ComponentProps<typeof WaypointProvider>["wrapper"]>
    >[] = [];
    function Wrapper(
      props: ComponentProps<
        NonNullable<ComponentProps<typeof WaypointProvider>["wrapper"]>
      >,
    ) {
      seen.push(props);
      useEffect(() => {
        mounted();
        return unmounted;
      }, []);
      return <section>{props.children}</section>;
    }
    const tree = (
      accent: string,
      extra: Partial<ComponentProps<typeof WaypointProvider>> = {},
    ) => (
      <HostTheme.Provider value={accent}>
        <WaypointProvider
          client={host.client}
          wrapper={Wrapper}
          useThemeTokens={hooked ? useHostTheme : undefined}
          {...extra}
        >
          <Probe />
        </WaypointProvider>
      </HostTheme.Provider>
    );
    const view = render(tree(PRIMARY));
    const element = view.getByRole("status");
    const check = (
      scheme: "light" | "dark",
      source: string,
      accent: string,
    ) => {
      expect(seen.at(-1)).toMatchObject({
        colorScheme: scheme,
        tokenSource: source,
        tokens: { accent },
      });
      expect(view.getByRole("status")).toBe(element);
      expect(mounted).toHaveBeenCalledTimes(1);
      expect(unmounted).not.toHaveBeenCalled();
    };
    check(
      hooked ? "dark" : "light",
      hooked ? "host" : "waypoint",
      hooked ? PRIMARY : lightTheme.accent,
    );
    view.rerender(tree(CHANGED));
    check(
      hooked ? "dark" : "light",
      hooked ? "host" : "waypoint",
      hooked ? CHANGED : lightTheme.accent,
    );
    view.rerender(tree(CHANGED, { theme: {} }));
    check(
      hooked ? "dark" : "light",
      "waypoint",
      hooked ? darkTheme.accent : lightTheme.accent,
    );
    view.rerender(
      tree(CHANGED, { theme: { accent: PRIMARY }, colorScheme: "light" }),
    );
    check("light", "waypoint", PRIMARY);
    view.rerender(tree(CHANGED, { colorScheme: "light" }));
    check("light", "waypoint", lightTheme.accent);
    view.rerender(tree(CHANGED, { colorScheme: "dark" }));
    check(
      "dark",
      hooked ? "host" : "waypoint",
      hooked ? CHANGED : darkTheme.accent,
    );
  });

for (const hooked of [false, true])
  it(`hydrates the server theme without replacing its descendants, hook=${hooked}`, async () => {
    const host = awaitedHost({
      messages: [assistant("hydrated", "Received before hydration")],
    });
    opened.push(host);
    await host.ready();
    await host.client.setDraft("Hydration draft");
    const errors: unknown[] = [];
    const tree: ReactNode = (
      <WaypointProvider
        client={host.client}
        useThemeTokens={hooked ? useHostTheme : undefined}
      >
        <Probe />
      </WaypointProvider>
    );
    const container = document.createElement("div");
    document.body.append(container);
    container.innerHTML = renderToString(tree);
    const output = container.querySelector("output");
    const html = container.innerHTML;
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      expect(html, "server rendering must produce content").not.toBe("");
      expect(
        output,
        "the server must render the conversation probe",
      ).not.toBeNull();
      expect(JSON.parse(output!.textContent!)).toMatchObject({
        draft: "Hydration draft",
        scheme: hooked ? "dark" : "light",
        conversation: {
          id: "conversation-a",
          messages: [{ id: "hydrated", content: "Received before hydration" }],
        },
      });
      await act(async () => {
        root = hydrateRoot(container, tree, {
          onRecoverableError: (error) => errors.push(error),
        });
      });
      expect(container.innerHTML).toBe(html);
      expect(container.querySelector("output")).toBe(output);
      expect(errors).toEqual([]);
    } finally {
      await act(async () => root?.unmount());
      container.remove();
    }
  });
