// A key binding such as "Mod+ArrowDown": parsed once, matched against a
// key event with exactly its modifiers, and written for assistive
// technology (aria-keyshortcuts) and for the eye.
import { describe, expect, it } from "vitest";
import {
  ariaKeyShortcuts,
  matchesShortcut,
  parseShortcut,
  shortcutHint,
} from "../../src/react/shortcut-keys";

const press = (
  key: string,
  modifiers: Partial<
    Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>
  > = {},
) => ({
  key,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...modifiers,
});

describe("shortcut keys", () => {
  it("Mod+ArrowDown formats as ⌘↓ and Meta+ArrowDown on Apple platforms, Ctrl+↓ and Control+ArrowDown elsewhere", () => {
    const apple = parseShortcut("Mod+ArrowDown", "apple")!;
    expect(shortcutHint(apple, "apple")).toBe("⌘↓");
    expect(ariaKeyShortcuts(apple)).toBe("Meta+ArrowDown");
    const other = parseShortcut("Mod+ArrowDown", "other")!;
    expect(shortcutHint(other, "other")).toBe("Ctrl+↓");
    expect(ariaKeyShortcuts(other)).toBe("Control+ArrowDown");
  });
  it("every modifier is written in a fixed order, and a letter in upper case", () => {
    const binding = parseShortcut("Shift+Alt+Ctrl+Meta+k", "other")!;
    expect(ariaKeyShortcuts(binding)).toBe("Control+Alt+Shift+Meta+k");
    expect(shortcutHint(binding, "other")).toBe("Ctrl+Alt+Shift+Meta+K");
    expect(shortcutHint(binding, "apple")).toBe("⌃⌥⇧⌘K");
    expect(shortcutHint(parseShortcut("Alt+End", "other")!, "other")).toBe(
      "Alt+End",
    );
  });
  it("a binding matches only with exactly its modifiers", () => {
    const binding = parseShortcut("Mod+ArrowDown", "other")!;
    expect(
      matchesShortcut(binding, press("ArrowDown", { ctrlKey: true })),
    ).toBe(true);
    expect(matchesShortcut(binding, press("ArrowDown"))).toBe(false);
    expect(
      matchesShortcut(binding, press("ArrowDown", { metaKey: true })),
    ).toBe(false);
    expect(
      matchesShortcut(
        binding,
        press("ArrowDown", { ctrlKey: true, shiftKey: true }),
      ),
    ).toBe(false);
    expect(matchesShortcut(binding, press("ArrowUp", { ctrlKey: true }))).toBe(
      false,
    );
    // A letter matches in either case: Shift or Caps Lock changes the key.
    const letter = parseShortcut("Shift+k", "other")!;
    expect(matchesShortcut(letter, press("K", { shiftKey: true }))).toBe(true);
  });
  it("Space is written Space for assistive technology and for the eye", () => {
    const space = parseShortcut("Shift+ ", "other")!;
    expect(ariaKeyShortcuts(space)).toBe("Shift+Space");
    expect(shortcutHint(space, "other")).toBe("Shift+Space");
  });
  it("an unknown modifier or an empty key is refused", () => {
    expect(parseShortcut("Hyper+ArrowDown", "other")).toBeUndefined();
    expect(parseShortcut("Ctrl+", "other")).toBeUndefined();
    expect(parseShortcut("", "other")).toBeUndefined();
    // "+" joins the parts, so the + key itself cannot be bound.
    expect(parseShortcut("Mod++", "other")).toBeUndefined();
  });
});
