// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { Fragment, StrictMode, useLayoutEffect } from "react";
import { config } from "../support/client";
import type { WaypointClient } from "../../src/core/client";
import {
  freshPage,
  holdCode,
  host,
  reply,
  type LazyPart,
} from "../support/broken-parts";

const clients: WaypointClient[] = [];
const roots: Root[] = [];
const boxes: HTMLElement[] = [];
afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  cleanup();
  for (const box of boxes.splice(0)) box.remove();
  for (const client of clients.splice(0)) client.dispose();
  await vi.dynamicImportSettled();
  vi.restoreAllMocks();
});

for (const skin of ["neutral", "antd"] as const)
  for (const [locale, general, specific, details, refresh] of [
    [
      "en",
      "The request could not be completed.",
      "Something went wrong for a moment. Try again.",
      "Details",
      "Refresh",
    ],
    ["zh-CN", "无法完成请求。", "刚才出了点问题，请重试。", "详情", "刷新"],
  ] as const)
    for (const mode of ["default", "package", "delegate", "host"] as const)
      for (const strict of [false, true])
        it(`${skin}, ${locale}, ${mode}, StrictMode=${strict}: problem sentences wait for hydration despite another root's download`, async () => {
          const page = await freshPage([]);
          const { context } = await import("../../src/react/ui");
          const packageFormat = page.createFormatter(locale);
          const hostSentence =
            locale === "en" ? "Host explanation." : "Host explanation (zh).";
          const format =
            mode === "default"
              ? undefined
              : mode === "package"
                ? packageFormat
                : (
                    key: Parameters<typeof packageFormat>[0],
                    values?: Parameters<typeof packageFormat>[1],
                  ) =>
                    mode === "host" && key === "chat.problem.retryable"
                      ? hostSentence
                      : packageFormat(key, values);
          const initial = mode === "host" ? hostSentence : general;
          const loaded = mode === "host" ? hostSentence : specific;
          const skinProps =
            skin === "antd"
              ? {
                  ...(await import("../../src/skin-antd/index")).antdSkin,
                  theme: page.lightTheme,
                }
              : {};
          const makeClient = async () => {
            const client = page.createWaypointClient(config());
            clients.push(client);
            await client.ready;
            client.report({ code: "retryable", id: "problem-reference" });
            return client;
          };
          const box = document.createElement("div");
          boxes.push(box);
          const commits: {
            sentence: string | null;
            details: boolean;
            word: string;
          }[] = [];
          function Formatter() {
            const { format } = context();
            const word = format("chat.problem.retryable");
            useLayoutEffect(() => {
              commits.push({
                sentence:
                  box.querySelector("[data-announcement] > span")?.firstChild
                    ?.textContent ?? null,
                details: !!box.querySelector("[data-problem-details]"),
                word,
              });
            });
            return (
              <output data-problem-format="">
                {word || format("chat.failure")}
                <span>{format("chat.problem.refresh")}</span>
              </output>
            );
          }
          const Mode = strict ? StrictMode : Fragment;
          const client = await makeClient();
          const tree = (
            <Mode>
              <page.WaypointProvider
                client={client}
                locale={locale}
                format={format}
                {...skinProps}
              >
                <page.WaypointChat />
                <Formatter />
              </page.WaypointProvider>
            </Mode>
          );
          const html = renderToString(tree);
          box.innerHTML = html;
          document.body.append(box);
          expect(
            box.querySelector("[data-announcement] > span")?.firstChild
              ?.textContent,
          ).toBe(initial);
          expect(box.querySelector("[data-problem-format]")?.textContent).toBe(
            initial + refresh,
          );
          expect(box.querySelector("[data-problem-details]")).toBeNull();
          const textarea = box.querySelector("textarea");
          const other = await makeClient();
          const mounted = render(
            <page.WaypointChat
              client={other}
              locale={locale}
              format={format}
              {...skinProps}
            />,
          );
          await act(() => vi.dynamicImportSettled());
          await waitFor(() =>
            expect(
              mounted.container.querySelector("[data-announcement] > span")
                ?.firstChild?.textContent,
            ).toBe(loaded),
          );
          const warm = render(
            <page.WaypointChat
              client={await makeClient()}
              locale={locale}
              format={format}
              {...skinProps}
            />,
          );
          expect(
            warm.container.querySelector("[data-announcement] > span")
              ?.firstChild?.textContent,
          ).toBe(loaded);
          const errors: unknown[] = [];
          await act(async () => {
            roots.push(
              hydrateRoot(box, tree, {
                onRecoverableError: (error) => errors.push(error),
              }),
            );
          });
          expect(errors).toEqual([]);
          expect(commits[0]).toEqual({
            sentence: initial,
            details: false,
            word: mode === "host" ? hostSentence : "",
          });
          expect(box.querySelector("textarea")).toBe(textarea);
          expect(renderToString(tree)).toBe(html);
          await waitFor(() =>
            expect(
              box.querySelector("[data-announcement] > span")?.firstChild
                ?.textContent,
            ).toBe(loaded),
          );
          expect(box.querySelector("[data-problem-format]")?.textContent).toBe(
            loaded + refresh,
          );
          expect(
            box.querySelector("[data-problem-details] summary")?.textContent,
          ).toBe(details);
          expect(
            box.querySelector("[data-problem-details]")?.textContent,
          ).toContain("problem-reference");
        });

const parts: LazyPart[] = [
  "actions",
  "attachments",
  "cards",
  "controls",
  "markdown",
];
for (const part of parts)
  for (const state of ["failed", "loading", "ready"] as const)
    it(`${part}: cold SSR survives another root's ${state} download`, async () => {
      const page = await freshPage(state === "failed" ? [part] : []);
      const makeClient = async () => {
        const client = page.createWaypointClient(
          host(
            {
              "conversation-a":
                part === "attachments"
                  ? []
                  : [
                      reply("a", "Stored text", {
                        status: part === "controls" ? "writing" : "completed",
                        blocks:
                          part === "cards"
                            ? [
                                {
                                  type: "choice",
                                  id: "choice",
                                  fallback: "Choose one",
                                  body: { mode: "single", options: ["One"] },
                                },
                              ]
                            : [],
                      }),
                    ],
            },
            ["widgets", "reply-stop"],
            part === "attachments"
              ? { attachments: { upload: async () => ({ id: "file" }) } }
              : {},
          ),
        );
        clients.push(client);
        await client.ready;
        return client;
      };
      const treeFor = (client: WaypointClient) => (
        <page.WaypointChat
          client={client}
          parts={
            part === "actions" ? undefined : { messageActions: () => null }
          }
          renderers={
            part === "markdown"
              ? undefined
              : { markdown: ({ text }) => <p>{text}</p> }
          }
        />
      );
      const client = await makeClient();
      const tree = treeFor(client);
      const html = renderToString(tree);
      const initial = document.createElement("div");
      initial.innerHTML = html;
      expect({
        failureSentences: [...initial.querySelectorAll('[role="alert"]')]
          .map((alert) => alert.textContent)
          .filter(Boolean),
        busyRetries: initial.querySelectorAll(
          '[role="alert"] button[aria-busy="true"]',
        ).length,
      }).toEqual({ failureSentences: [], busyRetries: 0 });
      const release =
        state === "loading" ? holdCode(page.code[part]) : undefined;
      try {
        const other = await makeClient();
        render(treeFor(other));
        await waitFor(() => expect(page.code[part].asked).toBe(1));
        if (state === "failed")
          await waitFor(() => expect(page.code[part].failed).toBe(1));
        else if (state === "ready") await act(() => vi.dynamicImportSettled());
        const afterHistory = renderToString(tree);
        const box = document.createElement("div");
        boxes.push(box);
        box.innerHTML = html;
        document.body.append(box);
        const readyPart = () => {
          switch (part) {
            case "actions":
              return within(box).queryByRole("button", {
                name: "Copy",
              });
            case "attachments":
              return box.querySelector('input[type="file"]');
            case "cards":
              return within(box).queryByRole("radio");
            case "controls":
              return within(box).queryByRole("button", {
                name: "Stop",
              });
            case "markdown":
              return box.querySelector(
                ".wp-markdown:not([data-markdown-fallback])",
              );
          }
        };
        const before = box.querySelector("textarea")!;
        before.focus();
        const errors: unknown[] = [];
        await act(async () => {
          roots.push(
            hydrateRoot(box, tree, {
              onRecoverableError: (error) => errors.push(error),
            }),
          );
        });
        expect(errors).toEqual([]);
        expect(box.querySelector("textarea")).toBe(before);
        expect(document.activeElement).toBe(before);
        // Server markup must not inherit the other root's browser history.
        expect(afterHistory).toBe(html);
        if (state === "failed")
          await waitFor(() =>
            expect(box.querySelector('[role="alert"]')?.textContent).toMatch(
              /could not be loaded|can't be formatted/,
            ),
          );
        else expect(box.querySelector("[data-render-failure]")).toBeNull();
        if (state !== "ready") expect(readyPart()).toBeNull();
        release?.();
        await act(() => vi.dynamicImportSettled());
        if (state !== "failed")
          await waitFor(() => expect(readyPart()).not.toBeNull());
        expect(box.querySelector("textarea")).toBe(before);
        expect(document.activeElement).toBe(before);
      } finally {
        release?.();
      }
    });
