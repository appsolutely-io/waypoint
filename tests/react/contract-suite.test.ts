// @vitest-environment jsdom
import { beforeAll, afterAll } from "vitest";
import { contractSuite } from "../support/contract-suite";
// The shared suite compares the body's attributes by name and value, so a
// contract that removes an attribute and puts it back with the same value,
// which moves it to the end of the list, still leaves the document as it
// found it.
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
