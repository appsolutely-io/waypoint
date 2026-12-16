import { maxTop } from "./transcript";

const VISIBLE_PIXEL = 1;
function padding(value: string, size: number): number {
  if (!value || value === "auto") return 0;
  const text = value.replace(/^calc\((.*)\)$/, "$1").replace(/\s+/g, "");
  const terms = text.match(/[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?(?:px|%)/gi);
  if (!terms || terms.join("") !== text) return NaN;
  return Math.max(
    0,
    terms.reduce(
      (sum, term) =>
        sum + parseFloat(term) * (term.endsWith("%") ? size / 100 : 1),
      0,
    ),
  );
}

/** One position rule for newly focused articles and retained reader controls. */
export function messagePosition(
  box: HTMLElement,
  article: HTMLElement,
  focus?: Element | null,
): number | undefined {
  const bounds = box.getBoundingClientRect();
  const view = box.ownerDocument.defaultView!;
  const style = view.getComputedStyle(box);
  const top =
    Math.max(bounds.top + box.clientTop, 0) +
    padding(style.scrollPaddingTop, box.clientHeight);
  const bottom =
    Math.min(bounds.top + box.clientTop + box.clientHeight, view.innerHeight) -
    padding(style.scrollPaddingBottom, box.clientHeight);
  const left =
    Math.max(bounds.left + box.clientLeft, 0) +
    padding(style.scrollPaddingLeft, box.clientWidth);
  const right =
    Math.min(bounds.left + box.clientLeft + box.clientWidth, view.innerWidth) -
    padding(style.scrollPaddingRight, box.clientWidth);
  if (
    !Number.isFinite(top + bottom + left + right) ||
    bottom - top < VISIBLE_PIXEL ||
    right - left < VISIBLE_PIXEL
  )
    return;
  const target = article.getBoundingClientRect();
  const focused = focus?.getBoundingClientRect() ?? target;
  let minimum = 0;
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
  if (minimum > maximum) return;
  const preferred =
    focus && focus !== article && article.contains(focus)
      ? box.scrollTop
      : box.scrollTop + target.top - bounds.top - box.clientTop;
  return Math.max(minimum, Math.min(preferred, maximum));
}
