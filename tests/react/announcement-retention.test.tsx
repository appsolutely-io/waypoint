// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ANNOUNCEMENT_BATCH_MS,
  AnnouncementContext,
  createAnnouncementStates,
  stopAnnouncements,
  useAnnouncements,
} from "../../src/react/announcements";
import { createFormatter } from "../../src/react/i18n";
import type { Conversation } from "../../src/protocol/generated";
import { assistant } from "../support/awaited";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function registry(strict: boolean, identified: boolean, paired = true) {
  const owner = createAnnouncementStates();
  const states = owner.records;
  let sibling = paired;
  const client = {};
  const format = createFormatter();
  let conversation: Conversation = {
    protocol: "1.1",
    id: "conversation",
    title: "Conversation",
    messages: [],
  };
  let epoch = 0;
  function Chat({ instanceKey }: { instanceKey?: string }) {
    const text = useAnnouncements(
      client,
      conversation,
      () => undefined,
      format,
      undefined,
      undefined,
      instanceKey,
    );
    return <output>{text}</output>;
  }
  const tree = (present = true) => {
    const content = (
      <AnnouncementContext.Provider value={owner}>
        {present &&
          (sibling ? ["first", "second"] : ["first"]).map((id) => (
            <Chat
              key={`${id}-${epoch}`}
              instanceKey={identified ? id : undefined}
            />
          ))}
      </AnnouncementContext.Provider>
    );
    return strict ? <StrictMode>{content}</StrictMode> : content;
  };
  const view = render(tree());
  return {
    owner,
    states,
    client,
    view,
    setSibling: (present: boolean) => {
      sibling = present;
      view.rerender(tree());
    },
    remount: () => {
      epoch++;
      view.rerender(tree());
    },
    complete: () => {
      conversation = {
        ...conversation,
        messages: [assistant("reply", "Answer")],
      };
      view.rerender(tree());
    },
    remove: () => view.rerender(tree(false)),
  };
}

it("keeps announcement records and concurrency metadata in independent owners", () => {
  const first = createAnnouncementStates();
  const second = createAnnouncementStates();
  expect(first).toHaveProperty("records", expect.any(Set));
  expect(first).toHaveProperty("concurrentAnonymous", false);
  expect(second).toHaveProperty("concurrentAnonymous", false);
  expect(first).not.toBe(second);
});

for (const strict of [false, true]) {
  it(`remembers anonymous overlap after a sibling is removed, StrictMode=${strict}`, async () => {
    vi.useFakeTimers();
    const h = registry(strict, false, false);
    h.setSibling(true);
    h.setSibling(false);
    h.complete();
    h.remount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_BATCH_MS + 50);
    });
    expect(
      [...h.view.container.querySelectorAll("output")].map(
        (node) => node.textContent,
      ),
    ).toEqual([""]);
    expect(h.owner).toHaveProperty("concurrentAnonymous", true);
    expect(createAnnouncementStates()).toHaveProperty(
      "concurrentAnonymous",
      false,
    );
    stopAnnouncements(h.states);
  });
  for (const stage of ["batch", "frame"] as const)
    it(`bounds anonymous records after repeated remounts and releases ${stage} work, StrictMode=${strict}`, async () => {
      vi.useFakeTimers();
      const h = registry(strict, false);
      for (let count = 0; count < 20; count++) {
        h.remount();
        await act(async () => {
          await Promise.resolve();
        });
        expect(
          h.states.size,
          "only active anonymous records and the transferable default remain",
        ).toBeLessThanOrEqual(3);
      }
      const mounted = [...h.states].filter((state) => state.publish);
      expect(mounted).toHaveLength(2);
      h.complete();
      expect(mounted.every((state) => state.timer !== undefined)).toBe(true);
      if (stage === "frame") {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_BATCH_MS);
        });
        expect(mounted.every((state) => state.frame !== undefined)).toBe(true);
      }
      h.remove();
      await act(async () => {
        await Promise.resolve();
      });
      expect([...h.states].every((state) => state.identity === h.client)).toBe(
        true,
      );
      expect(h.states.size).toBeLessThanOrEqual(1);
      for (const state of mounted) {
        expect(state.publish).toBeUndefined();
        expect(
          state.latest,
          "retired anonymous records release transcript and region inputs",
        ).toBeUndefined();
        expect(state.timer).toBeUndefined();
        expect(state.frame).toBeUndefined();
        expect(state.held).toBeUndefined();
      }
      expect(
        vi.getTimerCount(),
        "removed anonymous chats leave no scheduled work",
      ).toBe(0);
      stopAnnouncements(h.states);
    });
  it(`retains keyed records and queued announcements across remounts, StrictMode=${strict}`, async () => {
    vi.useFakeTimers();
    const h = registry(strict, true);
    const records = [...h.states];
    h.complete();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    h.remount();
    expect(h.states.size).toBe(2);
    for (const state of records) expect(h.states.has(state)).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_BATCH_MS);
    });
    expect(
      [...h.view.container.querySelectorAll("output")].map(
        (node) => node.textContent,
      ),
    ).toEqual(["New reply", "New reply"]);
    h.remove();
    expect(
      h.states.size,
      "recoverable logical histories belong to the provider lifetime",
    ).toBe(2);
    stopAnnouncements(h.states);
    expect(vi.getTimerCount()).toBe(0);
  });
}
