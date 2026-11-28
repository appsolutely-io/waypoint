// A key binding written as modifiers and a key joined by "+", such as
// "Mod+ArrowDown". `Mod` is Command on Apple platforms and Control
// elsewhere; the other modifiers are `Ctrl`, `Alt`, `Shift` and `Meta`. The
// key is a `KeyboardEvent.key` value.

/** Where a binding is used: `Mod` and the hint's look depend on it. */
export type ShortcutPlatform = "apple" | "other";

export interface Shortcut {
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

type ModifierName = "ctrl" | "alt" | "shift" | "meta";
// Written in this order, the order platforms list modifiers in.
const ORDER: readonly ModifierName[] = ["ctrl", "alt", "shift", "meta"];
const ARIA: Record<ModifierName, string> = {
  ctrl: "Control",
  alt: "Alt",
  shift: "Shift",
  meta: "Meta",
};
const TEXT: Record<ModifierName, string> = {
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift",
  meta: "Meta",
};
const APPLE: Record<ModifierName, string> = {
  ctrl: "⌃",
  alt: "⌥",
  shift: "⇧",
  meta: "⌘",
};
const KEY_TEXT: Readonly<Record<string, string>> = {
  ArrowDown: "↓",
  ArrowUp: "↑",
  ArrowLeft: "←",
  ArrowRight: "→",
  " ": "Space",
};

/**
 * Reads the platform from the browser. Call it only after mount or in an
 * event handler: rendering never reads browser globals.
 */
export function shortcutPlatform(): ShortcutPlatform {
  const browser = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const name = browser.userAgentData?.platform ?? browser.platform;
  return /Mac|iPhone|iPad|iPod/.test(name) ? "apple" : "other";
}

/**
 * The binding, or `undefined` for an unknown modifier or an empty key. The
 * `+` key cannot be bound: `+` joins the parts.
 */
export function parseShortcut(
  binding: string,
  platform: ShortcutPlatform,
): Shortcut | undefined {
  const parts = binding.split("+");
  const key = parts.pop();
  if (!key) return undefined;
  const shortcut: Shortcut = {
    key,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
  };
  for (const part of parts) {
    switch (part) {
      case "Mod":
        shortcut[platform === "apple" ? "meta" : "ctrl"] = true;
        break;
      case "Ctrl":
        shortcut.ctrl = true;
        break;
      case "Alt":
        shortcut.alt = true;
        break;
      case "Shift":
        shortcut.shift = true;
        break;
      case "Meta":
        shortcut.meta = true;
        break;
      default:
        return undefined;
    }
  }
  return shortcut;
}

/** Whether the event is the binding's key with exactly its modifiers. */
export function matchesShortcut(
  shortcut: Shortcut,
  event: Pick<
    KeyboardEvent,
    "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"
  >,
): boolean {
  // A single character matches in either case: Shift or Caps Lock changes
  // the key's value.
  const key =
    shortcut.key.length === 1
      ? event.key.toLowerCase() === shortcut.key.toLowerCase()
      : event.key === shortcut.key;
  return (
    key &&
    event.ctrlKey === shortcut.ctrl &&
    event.altKey === shortcut.alt &&
    event.shiftKey === shortcut.shift &&
    event.metaKey === shortcut.meta
  );
}

const active = (shortcut: Shortcut) =>
  ORDER.filter((modifier) => shortcut[modifier]);

/** The binding as `aria-keyshortcuts` (WAI-ARIA 1.2) writes it. */
export function ariaKeyShortcuts(shortcut: Shortcut): string {
  return [
    ...active(shortcut).map((modifier) => ARIA[modifier]),
    shortcut.key === " " ? "Space" : shortcut.key,
  ].join("+");
}

/** The binding as shown: `⌘↓` on Apple platforms, `Ctrl+↓` elsewhere. */
export function shortcutHint(
  shortcut: Shortcut,
  platform: ShortcutPlatform,
): string {
  const key =
    KEY_TEXT[shortcut.key] ??
    (shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key);
  return platform === "apple"
    ? active(shortcut)
        .map((modifier) => APPLE[modifier])
        .join("") + key
    : [...active(shortcut).map((modifier) => TEXT[modifier]), key].join("+");
}
