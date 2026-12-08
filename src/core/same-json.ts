// JSON compared by content: every object's keys in order, so two values are
// the same when only the order their keys were set in differs. Array order
// and string bytes still count, so a canonical request body in another byte
// order is another body. It compares what JSON sends, so what JSON cannot
// tell apart is the same: a key set to undefined and a missing key, NaN and
// null, -0 and 0, a Date and its ISO string.
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_, item: unknown) =>
    item && typeof item == "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : item,
  );

/** Whether two JSON values have the same content, whatever their key order. */
export const sameJson = (a: unknown, b: unknown): boolean =>
  canonicalJson(a) === canonicalJson(b);
