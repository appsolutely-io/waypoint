import { runInNewContext } from "node:vm";

class HostPromise<T> extends Promise<T> {}
export type ReturnedKind = "native" | "foreign" | "subclass" | "thenable";
export const returnedPromise = <T>(
  kind: ReturnedKind,
  value: T,
  failed = false,
): Promise<T> => {
  if (kind === "native")
    return failed ? Promise.reject(value) : Promise.resolve(value);
  if (kind === "foreign")
    return runInNewContext(
      failed ? "Promise.reject(value)" : "Promise.resolve(value)",
      { value },
    ) as Promise<T>;
  if (kind === "subclass")
    return failed ? HostPromise.reject(value) : HostPromise.resolve(value);
  return {
    then(resolve: (value: T) => void, reject: (value: T) => void) {
      (failed ? reject : resolve)(value);
    },
  } as unknown as Promise<T>;
};
