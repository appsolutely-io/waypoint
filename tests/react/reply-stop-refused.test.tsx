// @vitest-environment jsdom
import { REFUSED } from "../support/reply-stop-constants";
// How the chat words a Stop the host definitely refused: the Problem under
// the reserved id gets its own sentence and a Refresh action, in the
// ordinary global Problem place and lifecycle.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { WaypointChat, defaultProblemText } from "../../src/react/index";
import { problemAction, problemView } from "../../src/hooks/index";
import { createFormatter } from "../../src/react/i18n";
import type { Problem } from "../../src/protocol/generated";
import { flush, refuseNow, stopHost } from "../support/reply-stop";

afterEach(cleanup);

const SENTENCE = "The reply you just asked to stop could not be stopped.";
const CODES = ["refused", "agreement-expired"] as const;
// Safe host detail, as a host words its own problems.
const DETAIL = { code: "availability", qualifier: "temporary" };

const alert = () => document.querySelector('main [role="alert"]');
const buttons = (within: Element | null) =>
  [...(within?.querySelectorAll("button") ?? [])].map(
    (button) => button.textContent,
  );

describe("the refused Stop Problem in the chat", () => {
  it("stop refusal problem offers refresh not retry for both codes", async () => {
    for (const code of CODES) {
      const problem: Problem = { code, id: REFUSED };
      expect(problemAction(problem), code).toBe("refresh");
      expect(problemView(problem), code).toEqual({
        key: "chat.reply.stopRefused",
        action: "refresh",
        code,
        id: REFUSED,
      });
      // Only the reserved id: the same codes elsewhere keep their action.
      expect(problemAction({ code, id: "stop-1" }), code).toBe(
        code === "refused" ? undefined : "retry",
      );
      const h = await stopHost();
      const view = render(<WaypointChat client={h.client} />);
      try {
        const pressed = await h.press();
        await act(() => refuseNow(h, pressed.done, code));
        await waitFor(() => expect(alert()?.textContent).toContain(SENTENCE));
        expect(buttons(alert()), code).toEqual(["Refresh"]);
        // The read that ended the freeze is in; none is left out to answer
        // for the click.
        await waitFor(() => expect(h.view().status, code).toBe("writing"));
        await act(flush);
        const reads = h.counts().reads;
        const refresh = vi.spyOn(h.client, "refresh");
        await act(async () => {
          alert()!.querySelector("button")!.click();
          await flush();
        });
        expect(refresh, code).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(h.counts().reads, code).toBe(reads + 1));
        await act(flush);
        expect(h.counts().reads, code).toBe(reads + 1);
        expect(h.counts().sends, code).toBe(1);
      } finally {
        view.unmount();
        h.dispose();
      }
    }
  });

  it.each(CODES)(
    "undefined problem text keeps the stock Stop sentence without Refresh (%s)",
    async (code) => {
      const h = await stopHost();
      const problemText = vi.fn(() => undefined);
      const view = render(
        <WaypointChat client={h.client} problemText={problemText} />,
      );
      try {
        const pressed = await h.press();
        await act(() => refuseNow(h, pressed.done, code));
        await waitFor(() => expect(alert()?.textContent).toBe(SENTENCE));
        expect(problemText).toHaveBeenCalledWith(
          { code, id: REFUSED },
          { answeredElsewhere: false },
        );
        expect(buttons(alert())).toEqual([]);
        view.rerender(
          <WaypointChat
            client={h.client}
            problemText={() => ({
              text: "Our Stop words",
              action: <button>Our recovery</button>,
            })}
          />,
        );
        expect(alert()?.textContent).toBe("Our Stop wordsOur recovery");
        expect(buttons(alert())).toEqual(["Our recovery"]);
        expect(alert()?.textContent).not.toContain(SENTENCE);
      } finally {
        view.unmount();
        h.dispose();
      }
    },
  );

  it("stop refusal custom problem text keyed by code receives reserved id", async () => {
    const format = createFormatter();
    const texts = {
      code: (problem: Problem) => ({
        text: CODES.includes(problem.code as never) ? "Code words" : "Other",
      }),
      host: (problem: Problem) => ({
        text: problem.host?.code ? "Host words" : "Plain words",
      }),
      id: (problem: Problem) => ({
        text: problem.id === REFUSED ? "Our Stop words" : "Other",
      }),
      fallThrough: (problem: Problem) =>
        problem.code === "closed"
          ? { text: "Closed" }
          : defaultProblemText(problem, format),
    };
    const shown = {
      code: "Code words",
      host: "Host words",
      id: "Our Stop words",
      fallThrough: SENTENCE,
    };
    for (const code of CODES)
      for (const kind of ["code", "host", "id", "fallThrough"] as const) {
        const received: Problem[] = [];
        const h = await stopHost();
        const view = render(
          <WaypointChat
            client={h.client}
            problemText={(problem) => {
              received.push(problem);
              return texts[kind](problem);
            }}
          />,
        );
        try {
          const pressed = await h.press();
          await act(() => refuseNow(h, pressed.done, code, 0, DETAIL));
          await waitFor(() =>
            expect(alert()?.textContent, `${code} ${kind}`).toBe(shown[kind]),
          );
          expect(received.at(-1), `${code} ${kind}`).toEqual({
            code,
            id: REFUSED,
            host: DETAIL,
          });
          // A host that words problems draws its own action.
          expect(buttons(alert()), `${code} ${kind}`).toEqual([]);
        } finally {
          view.unmount();
          h.dispose();
        }
      }
  });

  it("stop selection after refusal keeps ordinary global problem placement", async () => {
    const h = await stopHost({ versioned: true });
    const view = render(<WaypointChat client={h.client} />);
    try {
      const pressed = await h.press();
      await act(() => refuseNow(h, pressed.done));
      await waitFor(() => expect(alert()?.textContent).toContain(SENTENCE));
      await act(async () => {
        await h.client.selectVersion("a", 2);
        await flush();
      });
      await waitFor(() =>
        expect(h.view()).toMatchObject({ version: 2, content: "History 2" }),
      );
      // The selected history is silent; the Problem stays where it was.
      expect(alert()?.textContent).toContain(SENTENCE);
      expect(h.view().problem).toEqual({ id: REFUSED, code: "refused" });
      expect(h.problems).toEqual([REFUSED]);
      for (const article of document.querySelectorAll("article"))
        expect(article.textContent).not.toContain(SENTENCE);
    } finally {
      view.unmount();
      h.dispose();
    }
  });

  it("stop replacement isolates late refusal without disposing old client", async () => {
    const old = await stopHost();
    const next = await stopHost();
    const view = render(<WaypointChat client={old.client} />);
    try {
      const pressed = await old.press();
      view.rerender(<WaypointChat client={next.client} />);
      await act(() => refuseNow(old, pressed.done));
      // The old core finishes its own work: it told its refusal and read.
      expect(old.view().problem).toEqual({ id: REFUSED, code: "refused" });
      expect(old.counts().sends).toBe(1);
      // The replacement shows none of it and sends nothing for it.
      expect(alert()?.textContent ?? "").toBe("");
      expect(next.view().problem).toBeNull();
      expect(next.counts().sends).toBe(0);
    } finally {
      view.unmount();
      old.dispose();
      next.dispose();
    }
  });

  it("stop refusal ordered with actual client replacement", async () => {
    for (const order of ["refused before", "refused after"] as const) {
      const old = await stopHost();
      const next = await stopHost();
      const view = render(<WaypointChat client={old.client} />);
      try {
        const pressed = await old.press();
        if (order === "refused before") {
          await act(() => refuseNow(old, pressed.done));
          await waitFor(() => expect(alert()?.textContent).toContain(SENTENCE));
        }
        const focused = document.activeElement;
        view.rerender(<WaypointChat client={next.client} />);
        if (order === "refused after")
          await act(() => refuseNow(old, pressed.done));
        await act(flush);
        // No Problem moves to the new client, and focus stays put.
        expect(alert()?.textContent ?? "", order).toBe("");
        expect(document.activeElement, order).toBe(focused);
        expect(next.problems, order).toEqual([]);
        expect(old.problems, order).toEqual([REFUSED]);
      } finally {
        view.unmount();
        old.dispose();
        next.dispose();
      }
    }
  });

  it("stop refusal ordered with ordinary problem alert lifecycle", async () => {
    // The refusal's alert behaves as any global Problem's: one alert, new on
    // each report, back on a remount while the Problem stands.
    for (const first of ["refusal", "ordinary"] as const) {
      const h = await stopHost();
      const view = render(<WaypointChat client={h.client} />);
      try {
        const pressed = await h.press();
        const ordinary = () =>
          h.client.report({ code: "unavailable", id: "storage-write" });
        if (first === "ordinary") act(ordinary);
        await act(() => refuseNow(h, pressed.done));
        if (first === "refusal") act(ordinary);
        const text =
          first === "ordinary"
            ? SENTENCE
            : "The site is unavailable right now. Try again.";
        await waitFor(() => expect(alert()?.textContent).toContain(text));
        expect(document.querySelectorAll('main [role="alert"]')).toHaveLength(
          1,
        );
        view.rerender(<></>);
        view.rerender(<WaypointChat client={h.client} />);
        await waitFor(() => expect(alert()?.textContent).toContain(text));
        expect(document.querySelectorAll('main [role="alert"]')).toHaveLength(
          1,
        );
        expect(h.counts().sends).toBe(1);
      } finally {
        view.unmount();
        h.dispose();
      }
    }
  });
});
