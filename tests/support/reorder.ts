// The same JSON value with every object's keys in reverse order; strings
// and array order stay as they are.
export const reorder = <T>(value: T): T =>
  (Array.isArray(value)
    ? value.map(reorder)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .reverse()
            .map(([key, item]) => [key, reorder(item)]),
        )
      : value) as T;
