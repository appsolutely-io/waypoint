import { maxTop } from "./transcript";

const VISIBLE_PIXEL = 1;
// Resolved scroll padding per box, reused while the computed value and
// the size it resolves against are unchanged, so measuring a percentage
// or a math function does not write a temporary element into the
// document on every check. Only the latest entry is kept.
const paddings = new WeakMap<HTMLElement, { key: string; value: number }>();
function padding(box: HTMLElement, value: string, size: number): number {
  if (!value || value === "auto") return 0;
  if (value.endsWith("px")) return Math.max(0, Number(value.slice(0, -2)));
  const key = `${size}:${value}`;
  const remembered = paddings.get(box);
  if (remembered?.key === key) return remembered.value;
  const document = box.ownerDocument;
  const container = document.createElement("div");
  const child = document.createElement("div");
  container.setAttribute("inert", "");
  container.setAttribute("aria-hidden", "true");
  container.style.cssText = `all:initial!important;position:fixed!important;left:0!important;top:0!important;width:${size}px!important;height:0!important;overflow:hidden!important;contain:strict!important;visibility:hidden!important;pointer-events:none!important;transform:scale(0)!important;transform-origin:0 0!important`;
  child.style.cssText =
    "all:initial!important;display:block!important;box-sizing:content-box!important;min-width:0!important;max-width:none!important;border:0!important;padding:0!important;height:0!important";
  child.style.setProperty("width", value, "important");
  container.append(child);
  try {
    (document.body ?? document.documentElement).append(container);
    const width = document.defaultView!.getComputedStyle(child).width;
    const resolved = width.endsWith("px")
      ? Math.max(0, Number(width.slice(0, -2)))
      : NaN;
    if (Number.isFinite(resolved)) paddings.set(box, { key, value: resolved });
    return resolved;
  } finally {
    container.remove();
  }
}

function messagePositions(
  box: HTMLElement,
  article: HTMLElement,
  focus?: Element | null,
): { minimum: number; maximum: number; preferred: number } | undefined {
  const bounds = box.getBoundingClientRect();
  const view = box.ownerDocument.defaultView!;
  const style = view.getComputedStyle(box);
  const top =
    Math.max(bounds.top + box.clientTop, 0) +
    padding(box, style.scrollPaddingTop, box.clientHeight);
  const bottom =
    Math.min(bounds.top + box.clientTop + box.clientHeight, view.innerHeight) -
    padding(box, style.scrollPaddingBottom, box.clientHeight);
  const left =
    Math.max(bounds.left + box.clientLeft, 0) +
    padding(box, style.scrollPaddingLeft, box.clientWidth);
  const right =
    Math.min(bounds.left + box.clientLeft + box.clientWidth, view.innerWidth) -
    padding(box, style.scrollPaddingRight, box.clientWidth);
  if (
    !Number.isFinite(top + bottom + left + right) ||
    bottom - top < VISIBLE_PIXEL ||
    right - left < VISIBLE_PIXEL
  )
    return;
  const target = article.getBoundingClientRect();
  const focused = focus?.getBoundingClientRect() ?? target;
  let minimum = Number.NEGATIVE_INFINITY;
  let maximum = maxTop(box);
  for (const rect of focus === box ? [target] : [target, focused]) {
    if (
      rect.height < VISIBLE_PIXEL ||
      Math.min(right, rect.right) - Math.max(left, rect.left) < VISIBLE_PIXEL
    )
      return;
    minimum = Math.max(
      minimum,
      box.scrollTop + rect.top - bottom + VISIBLE_PIXEL,
    );
    maximum = Math.min(
      maximum,
      box.scrollTop + rect.bottom - top - VISIBLE_PIXEL,
    );
  }
  // Native scroll rounding must not reduce a one-pixel intersection.
  minimum = Math.ceil(minimum);
  maximum = Math.floor(maximum);
  // The scroll floor decides whether any position exists at all.
  if (Math.max(0, minimum) > maximum) return;
  const preferred =
    focus && focus !== article && article.contains(focus)
      ? box.scrollTop
      : box.scrollTop + target.top - top;
  return { minimum, maximum, preferred };
}

/** One placement decision for a host navigation: the position to scroll
 * to, and the offset the article is held at while the transcript is
 * paused. Both follow the same rule — the preferred position nearest the
 * one that keeps the article and the focus target at least one pixel
 * inside the permitted area — except that the position also stops at the
 * transcript's top, while the hold keeps the rule's own coordinate, so a
 * landing the top clamps can still reach its requested offset when room
 * arrives. */
export function messagePlacement(
  box: HTMLElement,
  article: HTMLElement,
  focus?: Element | null,
): { top: number; hold: number } | undefined {
  const range = messagePositions(box, article, focus);
  if (!range) return;
  const chosen = Math.max(
    range.minimum,
    Math.min(range.preferred, range.maximum),
  );
  return {
    top: Math.max(0, chosen),
    hold:
      article.getBoundingClientRect().top -
      box.getBoundingClientRect().top +
      box.scrollTop -
      chosen,
  };
}

/** One position rule for newly focused articles and retained reader controls. */
export function messagePosition(
  box: HTMLElement,
  article: HTMLElement,
  focus?: Element | null,
): number | undefined {
  return messagePlacement(box, article, focus)?.top;
}

export function messageVisible(
  box: HTMLElement,
  article: HTMLElement,
  focus?: Element | null,
): boolean {
  const range = messagePositions(box, article, focus);
  return (
    !!range && box.scrollTop >= range.minimum && box.scrollTop <= range.maximum
  );
}
