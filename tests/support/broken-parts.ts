// The parts of a chat that load on their own, each able to fail, be held
// back, and count how often its code was asked for.
import { createElement, type ComponentType } from "react";
import { vi } from "vitest";
import type { Message } from "../../src/protocol/generated";
import type { ClientConfig } from "../../src/core/client";
import { config } from "./client";

const modules = {
  actions: "message-actions",
  attachments: "composer-attachments",
  cards: "blocks",
  controls: "reply-controls",
  markdown: "markdown",
};
export type LazyPart = keyof typeof modules;
export interface Code {
  asked: number;
  failed: number;
  broken: boolean;
  hold?: Promise<void>;
  /** The code loads, and what it draws throws. */
  throws?: boolean;
}
const pendingLoads = new Set<Promise<unknown>>();
/** A fresh page: no part's code loaded, and `broken` ones failing. */
export async function freshPage(broken: readonly LazyPart[]) {
  // A factory waiting before original() is outside Vitest's tracked import graph.
  do {
    await Promise.allSettled(pendingLoads);
    await vi.dynamicImportSettled();
  } while (pendingLoads.size);
  vi.resetModules();
  const code = {} as Record<LazyPart, Code>;
  for (const part of Object.keys(modules) as LazyPart[]) {
    const own: Code = (code[part] = {
      asked: 0,
      failed: 0,
      broken: broken.includes(part),
    });
    vi.doMock(`../../src/react/${modules[part]}`, (original) => {
      const loading = (async () => {
        own.asked++;
        await own.hold;
        if (own.broken) {
          own.failed++;
          throw new Error(`No code for ${part}`);
        }
        const actual = await original<Record<string, unknown>>();
        if (part !== "markdown") return actual;
        const Actual = actual.default as ComponentType<object>;
        return {
          ...actual,
          default: (props: object) => {
            if (own.throws) throw new Error(`Nothing drawn for ${part}`);
            return createElement(Actual, props);
          },
        };
      })();
      pendingLoads.add(loading);
      return loading.finally(() => pendingLoads.delete(loading));
    });
  }
  return {
    code,
    ...(await import("../../src/react/index")),
    ...(await import("../../src/core/client")),
  };
}
/** Holds a part's next load until the returned function is called. */
export function holdCode(code: Code): () => void {
  let release!: () => void;
  code.hold = new Promise<void>((done) => {
    release = () => {
      code.hold = undefined;
      done();
    };
  });
  return release;
}
export const reply = (
  id: string,
  content: string,
  extra: Partial<Message> = {},
): Message => ({
  id,
  role: "assistant",
  content,
  blocks: [],
  createdAt: 1,
  status: "completed",
  ...extra,
});
/** A host whose conversations hold what `shown` says for each id. */
export function host(
  shown: Record<string, Message[]>,
  capabilities: string[] = [],
  extra: Partial<ClientConfig> = {},
): ClientConfig {
  const base = config();
  return {
    ...base,
    ...extra,
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        capabilities,
        ...(capabilities.includes("reply-stop") && { agreementId: "binding" }),
      }),
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: id,
        messages: shown[id] ?? [],
      }),
      ...extra.transport,
    },
  };
}
