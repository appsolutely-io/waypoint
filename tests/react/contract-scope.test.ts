// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { createScope } from "../../src/testing/scope";
import {
  createScriptedTransport,
  createTestPlatform,
} from "../../src/testing/transport";
function scopeWithClient() {
  const scope = createScope();
  const client = scope.client({
    accountId: "test-account",
    conversationId: "test-conversation",
    platform: createTestPlatform(),
    transport: createScriptedTransport().transport,
  });
  const dispose = client.dispose.bind(client);
  vi.spyOn(client, "dispose").mockImplementation(() => {
    dispose();
    throw new Error("dispose failed");
  });
  return scope;
}
it("a failed contract keeps its own error and carries the dispose error as its cause", () => {
  const scope = scopeWithClient();
  const failure = new Error("contract failed");
  const thrown = scope.closeAfter(failure);
  expect(thrown).toBe(failure);
  expect(failure.cause).toBeInstanceOf(Error);
  expect((failure.cause as Error).message).toBe("dispose failed");
});
it("a failed contract whose error has a cause keeps it and carries the teardown error beside it", () => {
  const scope = scopeWithClient();
  const own = new Error("own cause");
  const failure = new Error("contract failed", { cause: own });
  expect(scope.closeAfter(failure)).toBe(failure);
  expect(failure.cause).toBe(own);
  expect(
    (failure as Error & { teardownError?: Error }).teardownError?.message,
  ).toBe("dispose failed");
});
it("a thrown value that cannot carry the teardown error comes first in an AggregateError", () => {
  const scope = scopeWithClient();
  const thrown = scope.closeAfter("contract failed") as AggregateError;
  expect(thrown).toBeInstanceOf(AggregateError);
  expect(thrown.errors[0]).toBe("contract failed");
  expect((thrown.errors[1] as Error).message).toBe("dispose failed");
});
it("a passed contract reports every teardown step that threw, in the order they threw", () => {
  const scope = createScope();
  scope.defer(() => {
    throw new Error("second");
  });
  scope.defer(() => {
    throw new Error("first");
  });
  let thrown: unknown;
  try {
    scope.close();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(AggregateError);
  expect(
    (thrown as AggregateError).errors.map((error: Error) => error.message),
  ).toEqual(["first", "second"]);
});
it("a passed contract rethrows a single teardown error as is", () => {
  const scope = scopeWithClient();
  expect(() => scope.close()).toThrow("dispose failed");
});
