import type { ReactElement } from "react";
import { render, type RenderResult } from "@testing-library/react";
import { createWaypointClient, type WaypointClient } from "../core/client";

// What a contract sets up, torn down in reverse order when it ends. Every
// step runs even if an earlier one throws, and no step's error is lost.
//
// When the contract passed, `close` rethrows a single teardown error as is
// and several as one AggregateError, in the order they were thrown.
//
// When the contract failed, `closeAfter` returns the contract's own error so
// a skin that also throws on unmount cannot hide the failure. The teardown
// errors are attached to it: as its `cause` when it has none of its own,
// otherwise as a non-enumerable `teardownError`, so an existing cause is
// never overwritten. An error that cannot carry either (a thrown primitive
// or a frozen object) is replaced by an AggregateError that lists it first.
//
// A contract renders into a container of its own and removes only that: a
// runner that gives up on a slow contract moves on while its body is still
// running, so its teardown must not reach the render of the next test.
export interface ContractScope {
  client(options: Parameters<typeof createWaypointClient>[0]): WaypointClient;
  render(element: ReactElement): RenderResult;
  defer(step: () => void): void;
  close(): void;
  closeAfter(error: unknown): unknown;
}
function combine(errors: unknown[]): unknown {
  return errors.length === 1
    ? errors[0]
    : new AggregateError(
        errors,
        `${errors.length} contract teardown steps failed`,
      );
}
function attach(error: unknown, teardown: unknown): unknown {
  if (
    (typeof error === "object" && error !== null) ||
    typeof error === "function"
  ) {
    if (Object.isExtensible(error)) {
      const key = "cause" in error ? "teardownError" : "cause";
      if (!(key in error)) {
        Object.defineProperty(error, key, {
          value: teardown,
          writable: true,
          configurable: true,
        });
        return error;
      }
    }
  }
  return new AggregateError(
    [error, teardown],
    "The contract failed and its teardown failed too",
  );
}
export function createScope(): ContractScope {
  const teardown: (() => void)[] = [];
  const run = () => {
    const failures: unknown[] = [];
    for (const step of teardown.splice(0).reverse()) {
      try {
        step();
      } catch (error) {
        failures.push(error);
      }
    }
    return failures;
  };
  return {
    client(options) {
      const client = createWaypointClient(options);
      teardown.push(() => client.dispose());
      return client;
    },
    render(element) {
      const container = document.body.appendChild(
        document.createElement("div"),
      );
      teardown.push(() => container.remove());
      const view = render(element, { container });
      teardown.push(() => view.unmount());
      return view;
    },
    defer(step) {
      teardown.push(step);
    },
    close() {
      const failures = run();
      if (failures.length) throw combine(failures);
    },
    closeAfter(error) {
      const failures = run();
      return failures.length ? attach(error, combine(failures)) : error;
    },
  };
}
