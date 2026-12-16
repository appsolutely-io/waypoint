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
function ancestry(element: Element): Element[] {
  const result: Element[] = [];
  for (let node: Element | null = element; node; node = node.parentElement)
    result.unshift(node);
  return result;
}
function topLayer(path: readonly Element[]): Element | null | undefined {
  try {
    return (
      [...path]
        .reverse()
        .find((node) => node.matches(":modal, :popover-open, :fullscreen")) ??
      null
    );
  } catch {
    return undefined;
  }
}
function zIndexApplies(element: Element): boolean | undefined {
  const view = element.ownerDocument.defaultView!;
  const style = view.getComputedStyle(element);
  const parent = element.parentElement;
  const layout = parent && view.getComputedStyle(parent).display;
  if (style.display === "contents" || layout === "contents") return;
  return (
    ["relative", "absolute", "fixed", "sticky"].includes(style.position) ||
    !!layout?.includes("flex") ||
    !!layout?.includes("grid")
  );
}
function stackingContext(element: Element): boolean {
  const style = element.ownerDocument.defaultView!.getComputedStyle(element);
  return (
    style.position === "fixed" ||
    style.position === "sticky" ||
    (style.zIndex !== "" &&
      style.zIndex !== "auto" &&
      zIndexApplies(element) === true) ||
    (style.opacity !== "" && Number(style.opacity) < 1) ||
    style.isolation === "isolate" ||
    (style.mixBlendMode !== "" && style.mixBlendMode !== "normal") ||
    [
      "transform",
      "translate",
      "rotate",
      "scale",
      "filter",
      "backdrop-filter",
      "perspective",
      "clip-path",
      "mask-image",
    ].some((property) => {
      const value = style.getPropertyValue(property);
      return value !== "" && value !== "none";
    }) ||
    /(^|\s)(layout|paint|strict|content)(\s|$)/.test(style.contain) ||
    /(^|,\s*)(transform|translate|rotate|scale|opacity|filter|backdrop-filter|perspective|clip-path|mask)(\s*,|$)/.test(
      style.willChange,
    ) ||
    (/(^|,\s*)z-index(\s*,|$)/.test(style.willChange) &&
      zIndexApplies(element) === true)
  );
}
// CSS painting order is independent of hit testing, including pointer-events:none.
function inFront(element: Element, target: Element): boolean | undefined {
  const a = ancestry(element),
    b = ancestry(target);
  const layerA = topLayer(a),
    layerB = topLayer(b);
  if (layerA === undefined || layerB === undefined) return;
  if (layerA !== layerB) return layerA ? (layerB ? undefined : true) : false;
  let common = 0;
  while (common < Math.min(a.length, b.length) && a[common] === b[common])
    common++;
  if (!common || common === a.length || common === b.length) return;
  // Final 2D styles cannot rank animated contexts or shared 3D depth.
  if (
    [...a.slice(common), ...b.slice(common)].some((node) => {
      const style = node.ownerDocument.defaultView!.getComputedStyle(node);
      return (
        zIndexApplies(node) === undefined ||
        style.transformStyle === "preserve-3d" ||
        style.animationName
          .split(",")
          .some((name) => name.trim() !== "" && name.trim() !== "none")
      );
    })
  )
    return;
  const branch = (path: Element[]) => {
    const below = path.slice(common);
    const context = below.find(stackingContext);
    const positioned = below.find((node) =>
      ["relative", "absolute", "fixed", "sticky"].includes(
        node.ownerDocument.defaultView!.getComputedStyle(node).position,
      ),
    );
    const node = context ?? positioned;
    const z =
      context &&
      zIndexApplies(context) === true &&
      context.ownerDocument.defaultView!.getComputedStyle(context).zIndex;
    return {
      node,
      level: z && z !== "auto" ? Number(z) : 0,
      path: node ? below.slice(0, below.indexOf(node) + 1) : [],
    };
  };
  const left = branch(a),
    right = branch(b);
  if (!Number.isFinite(left.level) || !Number.isFinite(right.level)) return;
  if (left.level !== right.level) return left.level > right.level;
  if (!!left.node !== !!right.node) return !!left.node;
  if (!left.node || !right.node) return;
  // Flex/grid ordering and fragmented inline painting need more than DOM order.
  if (
    [...left.path, ...right.path].some((node) => {
      const style = node.ownerDocument.defaultView!.getComputedStyle(node);
      const parent =
        node.parentElement &&
        node.ownerDocument.defaultView!.getComputedStyle(node.parentElement);
      return (
        style.display === "inline" ||
        parent?.display.includes("flex") ||
        parent?.display.includes("grid")
      );
    })
  )
    return;
  const order = right.node.compareDocumentPosition(left.node);
  if (order & Node.DOCUMENT_POSITION_DISCONNECTED) return;
  return !!(order & Node.DOCUMENT_POSITION_FOLLOWING);
}
function stickyRect(
  element: Element,
  rect: Rect,
  normalize: (rect: DOMRect) => Rect,
): Rect | undefined {
  for (
    let parent = element.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    const style = element.ownerDocument.defaultView!.getComputedStyle(parent);
    const clipsX = /^(auto|scroll|hidden|clip)$/.test(style.overflowX);
    const clipsY = /^(auto|scroll|hidden|clip)$/.test(style.overflowY);
    if (clipsX || clipsY) {
      const bounds = parent.getBoundingClientRect();
      const clip = normalize(bounds);
      if (clipsX) {
        rect = {
          ...rect,
          left: Math.max(rect.left, clip.left + parent.clientLeft),
          right: Math.min(
            rect.right,
            bounds.width
              ? bounds.left + parent.clientLeft + parent.clientWidth
              : clip.right,
          ),
        };
      }
      if (clipsY) {
        rect = {
          ...rect,
          top: Math.max(rect.top, clip.top + parent.clientTop),
          bottom: Math.min(
            rect.bottom,
            bounds.top + parent.clientTop + parent.clientHeight,
          ),
        };
      }
      if (!area(rect)) return;
    }
    if (topLayer([parent])) break;
  }
  return rect;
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
        Number(style.opacity) === 0 ||
        (inFront(element, article) === false &&
          (!focus || inFront(element, focus) === false))
      )
        return [];
      const bounds = element.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return [];
      const rect =
        style.position === "sticky"
          ? stickyRect(element, normalize(bounds), normalize)
          : normalize(bounds);
      return rect && area(rect) ? [rect] : [];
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
