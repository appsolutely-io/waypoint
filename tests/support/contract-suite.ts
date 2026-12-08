import { it, expect } from "vitest";
import type { ContractSuite } from "../../src/testing/index";
// A contract suite that also checks every contract leaves the document as it
// found it: its render unmounted and its container removed, the caller's own
// nodes the same elements with the same markup, and the body's attributes
// unchanged. A node of the caller's sits in the document while it runs. The
// body's attributes are put back afterwards whatever happened, so a contract
// that leaks one fails itself and not the tests after it.
export const contractSuite: ContractSuite = {
  test: (name, run) =>
    it(name, async () => {
      // Compared by name, not position: removing an attribute and setting it
      // again with the same value moves it to the end of the list.
      const attributes = () =>
        [...document.body.attributes]
          .map(({ name, value }) => [name, value] as const)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const before = attributes();
      const caller = document.body.appendChild(document.createElement("p"));
      caller.textContent = "Caller node";
      try {
        const children = [...document.body.children];
        const markup = document.body.innerHTML;
        await run();
        const after = [...document.body.children];
        expect(after.length).toBe(children.length);
        after.forEach((child, index) => expect(child).toBe(children[index]));
        expect(document.body.innerHTML).toBe(markup);
        expect(attributes()).toEqual(before);
      } finally {
        caller.remove();
        for (const { name } of [...document.body.attributes]) {
          document.body.removeAttribute(name);
        }
        for (const [name, value] of before) {
          document.body.setAttribute(name, value);
        }
      }
    }),
  assert: {
    equal: (a, b) => expect(a).toEqual(b),
    ok: (a) => expect(a).toBeTruthy(),
  },
};
