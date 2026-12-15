// A failed load of the lazy page-reading chunk must not last as long as the
// client: the next read asks for the chunk again.
import { expect, it, vi } from "vitest";
import type { ConversationPage } from "../../src/protocol/generated";
const chunk = vi.hoisted(() => ({ asked: 0, failures: 0 }));
vi.mock("../../src/core/conversation-pages", async (original) => {
  chunk.asked++;
  if (chunk.asked <= chunk.failures)
    throw new Error("The page chunk could not be loaded.");
  return await original();
});
import { createWaypointClient } from "../../src/core/client";
import { config } from "../support/client";

it("asks for the page chunk again after each failed load, then reads with it", async () => {
  chunk.failures = 2;
  const cfg = config();
  const readPage = vi.fn(async (): Promise<ConversationPage> => ({
    conversation: {
      protocol: "1.0",
      id: "conversation-a",
      title: "Title",
      messages: [
        {
          id: "latest",
          role: "assistant",
          content: "Hello",
          blocks: [],
          createdAt: 1,
        },
      ],
    },
    snapshotId: "snapshot-a",
    olderCursor: null,
    outline: [
      { id: "latest", role: "assistant", text: "Hello", revision: "1" },
    ],
    heldClientMessageIds: [],
  }));
  cfg.transport.readPage = readPage;
  const client = createWaypointClient(cfg);
  await client.ready;
  expect(chunk.asked).toBe(1);
  expect(client.getSnapshot().conversation).toBeNull();
  await client.refresh();
  expect(chunk.asked).toBe(2);
  expect(client.getSnapshot().conversation).toBeNull();
  expect(readPage).not.toHaveBeenCalled();
  await client.refresh();
  expect(chunk.asked).toBe(3);
  expect(client.getSnapshot().conversation?.messages[0]?.content).toBe("Hello");
  // A loaded chunk is kept.
  await client.refresh();
  expect(chunk.asked).toBe(3);
  expect(readPage).toHaveBeenCalledTimes(2);
  client.dispose();
});
