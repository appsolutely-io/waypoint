// @vitest-environment jsdom
import { beforeAll, afterAll, it, expect } from "vitest";
import {
  contractSuite,
  leavesDocumentUnchanged,
} from "../support/contract-suite";
// The shared suite compares the body's attributes by name and value, so a
// contract that removes an attribute and puts it back with the same value,
// which moves it to the end of the list, still leaves the document as it
// found it, while a changed value, an added attribute or a removed one fails
// and is put back.
beforeAll(() => {
  document.body.setAttribute("class", "page");
  document.body.setAttribute("data-mode", "light");
});
afterAll(() => {
  document.body.removeAttribute("class");
  document.body.removeAttribute("data-mode");
});
contractSuite.test(
  "an attribute removed and restored with the same value passes",
  async () => {
    const value = document.body.getAttribute("class") ?? "";
    document.body.removeAttribute("class");
    document.body.setAttribute("class", value);
  },
);
const restored = () => {
  expect(document.body.getAttribute("class")).toBe("page");
  expect(document.body.getAttribute("data-mode")).toBe("light");
  expect(document.body.hasAttribute("data-extra")).toBe(false);
};
it("a changed attribute value fails and is put back", async () => {
  await expect(
    leavesDocumentUnchanged(async () => {
      document.body.setAttribute("class", "other");
    }),
  ).rejects.toThrow();
  restored();
});
it("an added attribute fails and is removed", async () => {
  await expect(
    leavesDocumentUnchanged(async () => {
      document.body.setAttribute("data-extra", "");
    }),
  ).rejects.toThrow();
  restored();
});
it("a removed attribute fails and is put back", async () => {
  await expect(
    leavesDocumentUnchanged(async () => {
      document.body.removeAttribute("data-mode");
    }),
  ).rejects.toThrow();
  restored();
});
