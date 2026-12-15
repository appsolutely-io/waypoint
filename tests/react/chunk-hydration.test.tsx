// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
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
