import { expect, it } from "vitest";
import { FrameOverlay } from "../../src/core/frame-overlay";
import type { Conversation, Message } from "../../src/protocol/generated";

const message: Message = {
  id: "a",
  role: "assistant",
  content: "Live body",
  blocks: [],
  createdAt: 1,
  versionIndex: 2,
  status: "writing",
};
const conversation = (messages: Message[]): Conversation => ({
  protocol: "1.2",
  id: "conversation-a",
  title: "Chat",
  messages,
});

for (const newerToken of [2, 4]) {
  it(`a rejected newer overlay still reconciles covered fields: token=${newerToken}`, () => {
    const overlay = new FrameOverlay();
    const patch: Partial<Message> = {
      content: "Stream body",
      blocks: [],
      steps: [{ id: "stream", status: "running" }],
    };
    overlay.writeMessage(message, patch, 3);
    const newer = { ...message, versionIndex: 4, content: "New host body" };
    expect(
      overlay.apply(
        conversation([newer]),
        newerToken,
        [message],
        undefined,
        () => false,
      ).messages,
    ).toEqual([newer]);
    const lower = { ...message, versionIndex: 1, content: "Earlier body" };
    expect(overlay.apply(conversation([lower]), 2, [newer]).messages).toEqual([
      newerToken > 3 ? lower : { ...lower, ...patch },
    ]);
  });
}

it("a newer read acknowledges presence even when its overlay is not displayed", () => {
  const overlay = new FrameOverlay();
  overlay.writeMessage(message, { content: "Stream body" }, 3, true);
  const newer = { ...message, versionIndex: 4, content: "New host body" };
  expect(
    overlay.apply(conversation([newer]), 4, [message], undefined, () => false)
      .messages,
  ).toEqual([newer]);
  expect(overlay.apply(conversation([]), 2, [newer]).messages).toEqual([]);
});
