// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { createFormSession } from "../../src/core/form-session";
import {
  createPopupGenerations,
  PopupGenerations,
  usePopupGeneration,
} from "../../src/react/form-generation";

afterEach(cleanup);

it("keeps popup records and session concurrency metadata in independent owners", () => {
  const first = createPopupGenerations();
  const second = createPopupGenerations();
  expect(first).toHaveProperty("records", expect.any(Set));
  expect(first).toHaveProperty("concurrentAnonymous", expect.any(WeakSet));
  expect(second).toHaveProperty("concurrentAnonymous", expect.any(WeakSet));
  expect(first).not.toBe(second);
});

for (const strict of [false, true])
  it(`remembers anonymous popup overlap for the session after a sibling is removed, StrictMode=${strict}`, async () => {
    const owner = createPopupGenerations();
    const session = createFormSession({
      fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
      ids: () => "request",
    });
    function Popup() {
      usePopupGeneration(session, true);
      return null;
    }
    const tree = (sibling: boolean, epoch = 0) => {
      const content = (
        <PopupGenerations.Provider value={owner}>
          <Popup key={`first-${epoch}`} />
          {sibling && <Popup key={`second-${epoch}`} />}
        </PopupGenerations.Provider>
      );
      return strict ? <StrictMode>{content}</StrictMode> : content;
    };
    const view = render(tree(false));
    view.rerender(tree(true));
    view.rerender(tree(false));
    await act(async () => {
      await Promise.resolve();
    });
    session.begin({ text: "Draft" });
    expect(session.getSnapshot().pending).toBe(true);
    view.rerender(tree(false, 1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      session.getSnapshot().pending,
      "returning to one anonymous popup does not restore handoff",
    ).toBe(false);
    expect(owner).toHaveProperty("concurrentAnonymous", expect.any(WeakSet));
    expect(owner.concurrentAnonymous.has(session)).toBe(true);
    expect(createPopupGenerations().concurrentAnonymous.has(session)).toBe(
      false,
    );
  });
