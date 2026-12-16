import { maxTop } from "./transcript";

interface Rect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}
const VISIBLE_PIXEL = 1;
const intersects = (a: Rect, b: Rect): Rect => ({
  top: Math.max(a.top, b.top),
  bottom: Math.min(a.bottom, b.bottom),
  left: Math.max(a.left, b.left),
  right: Math.min(a.right, b.right),
});
const area = (rect: Rect): boolean =>
  rect.bottom - rect.top >= VISIBLE_PIXEL &&
  rect.right - rect.left >= VISIBLE_PIXEL;
function exposed(
  rect: Rect,
  viewport: Rect,
  blockers: readonly Rect[],
): boolean {
  let pieces = [intersects(rect, viewport)].filter(area);
  for (const blocker of blockers) {
    pieces = pieces.flatMap((piece) => {
      const cut = intersects(piece, blocker);
      if (!area(cut)) return [piece];
      return [
        { ...piece, bottom: cut.top },
        { ...piece, top: cut.bottom },
        {
          ...cut,
          top: piece.top,
          bottom: piece.bottom,
          right: cut.left,
          left: piece.left,
        },
        {
          ...cut,
          top: piece.top,
          bottom: piece.bottom,
          left: cut.right,
          right: piece.right,
        },
      ].filter(area);
    });
    if (!pieces.length) return false;
  }
  return pieces.length > 0;
}
/** One position rule for newly focused articles and retained reader controls. */
export function messagePosition(
  box: HTMLElement,
  article: HTMLElement,
  focus?: Element | null,
): number | undefined {
  const bounds = box.getBoundingClientRect();
  const viewport: Rect = {
    top: Math.max(bounds.top + box.clientTop, 0),
    bottom: Math.min(
      bounds.top + box.clientTop + box.clientHeight,
      box.ownerDocument.defaultView?.innerHeight ?? Infinity,
    ),
    left: bounds.width ? Math.max(0, bounds.left + box.clientLeft) : 0,
    right: bounds.width
      ? Math.min(
          bounds.right - box.clientLeft,
          box.ownerDocument.defaultView?.innerWidth ?? Infinity,
        )
      : VISIBLE_PIXEL,
  };
  const normalize = (rect: DOMRect): Rect => ({
    top: rect.top,
    bottom: rect.bottom,
    left: rect.width ? rect.left : viewport.left,
    right: rect.width ? rect.right : viewport.right,
  });
  const target = normalize(article.getBoundingClientRect());
  const focusRect = focus?.getBoundingClientRect();
  const retained = !!focus && article.contains(focus) && focus !== article;
  const focused = focusRect?.height ? normalize(focusRect) : target;
  if (focus && !article.contains(focus) && !focusRect?.height) return;
  const preferred = retained
    ? box.scrollTop
    : box.scrollTop + target.top - bounds.top - box.clientTop;
  const blockers = [...box.ownerDocument.querySelectorAll("*")].flatMap(
    (element) => {
      if (
        element.contains(article) ||
        article.contains(element) ||
        focus?.contains(element)
      )
        return [];
      const style = box.ownerDocument.defaultView!.getComputedStyle(element);
      if (
        (style.position !== "fixed" && style.position !== "sticky") ||
        style.display === "none" ||
        style.visibility !== "visible" ||
        Number(style.opacity) === 0
      )
        return [];
      const rect = element.getBoundingClientRect();
      return rect.width && rect.height ? [normalize(rect)] : [];
    },
  );
  const clamp = (top: number) => Math.max(0, Math.min(top, maxTop(box)));
  const candidates = [preferred, box.scrollTop, 0, maxTop(box)];
  for (const rect of [target, focused])
    for (const edge of [
      viewport.top,
      viewport.bottom,
      ...blockers.flatMap((rect) => [rect.top, rect.bottom]),
    ]) {
      candidates.push(
        box.scrollTop + rect.top - edge + VISIBLE_PIXEL,
        box.scrollTop + rect.bottom - edge - VISIBLE_PIXEL,
      );
    }
  const shift = (rect: Rect, top: number): Rect => ({
    ...rect,
    top: rect.top + box.scrollTop - top,
    bottom: rect.bottom + box.scrollTop - top,
  });
  return [...new Set(candidates.map(clamp))]
    .sort(
      (a, b) => Math.abs(a - clamp(preferred)) - Math.abs(b - clamp(preferred)),
    )
    .find(
      (top) =>
        exposed(shift(target, top), viewport, blockers) &&
        exposed(shift(focused, top), viewport, blockers),
    );
}
