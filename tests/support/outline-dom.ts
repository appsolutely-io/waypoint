// What the outline shows, read from the document alone: this module imports
// nothing of the chat, so a test that loads the chat afresh can use it.
export const outlineStatus = () =>
  document.querySelector("nav[data-outline] [role=status]")?.textContent ?? "";
export const outlineIds = () =>
  [...document.querySelectorAll("[data-outline-link]")].map((link) =>
    link.getAttribute("data-outline-link"),
  );
