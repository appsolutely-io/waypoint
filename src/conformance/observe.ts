import type { Conversation } from "../protocol/generated";
import type { HttpResult } from "./index";
import type { ConformanceRun } from "./run-context";

declare const setTimeout: (callback: () => void, ms: number) => unknown;
declare const clearTimeout: (timer: unknown) => void;

export function waitFor(
  ms: number,
  context: ConformanceRun,
): { promise: Promise<void>; cancel(): void } {
  const signal = context.signal;
  let cancel = () => {};
  const promise = new Promise<void>((resolve) => {
    cancel = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      resolve();
    };
    const timer = setTimeout(cancel, ms);
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
  });
  return { promise, cancel };
}

export function unanswered(error: unknown, recoverRedirect = false): undefined {
  if (
    !recoverRedirect &&
    (error as { refusedRedirect?: boolean } | null)?.refusedRedirect
  )
    throw error;
  return undefined;
}

export async function allUnchanged(
  reads: readonly (() => Promise<boolean | undefined>)[],
): Promise<boolean | undefined> {
  let readable = true;
  for (const read of reads) {
    const value = await read().catch(unanswered);
    if (value === false) return false;
    if (value === undefined) readable = false;
  }
  return readable ? true : undefined;
}

export async function readObservation<T>(
  read: () => Promise<T>,
  judge: (value: T) => boolean | undefined,
): Promise<boolean | undefined> {
  const value = await read().catch(unanswered);
  if (value === undefined) return undefined;
  try {
    return judge(value);
  } catch {
    return false;
  }
}

export async function readAvailable<T>(
  read: () => Promise<T | undefined>,
  context: ConformanceRun,
  posted = Date.now(),
  recoverRedirect = false,
): Promise<T | undefined> {
  for (;;) {
    if (context.signal?.aborted) return undefined;
    const last = Date.now() - posted >= context.deadlineMs;
    const value = await read().catch((error) =>
      unanswered(error, recoverRedirect),
    );
    if (context.signal?.aborted) return undefined;
    if (value !== undefined) return value;
    if (last) return undefined;
    const wait = Math.min(
      context.pollMs,
      Math.max(0, posted + context.deadlineMs - Date.now()),
    );
    await waitFor(wait, context).promise;
  }
}

export async function refusalUnchanged(
  read: () => Promise<boolean | undefined>,
  context: ConformanceRun,
): Promise<boolean> {
  const posted = Date.now();
  if ((await readAvailable(read, context, posted, true)) !== true) return false;
  await waitFor(context.pollMs, context).promise;
  return (await readAvailable(read, context, posted, true)) === true;
}

export function refusalMessagesUnchanged(
  read: () => Promise<HttpResult>,
  judge: (messages: Conversation["messages"]) => boolean,
  context: ConformanceRun,
): Promise<boolean> {
  return refusalUnchanged(
    () =>
      readObservation(read, (response) => {
        const messages = (response.body as Conversation | null)?.messages;
        return response.status === 200 && Array.isArray(messages)
          ? judge(messages)
          : undefined;
      }),
    context,
  );
}

export function readStatus(status: number): boolean | undefined {
  return !status || status >= 500 || refusalStatus(status) === undefined
    ? undefined
    : status >= 200 && status < 300;
}

export function skipOnce(skipped: string[], name: string): void {
  if (!skipped.includes(name)) skipped.push(name);
}

export function refusalStatus(status?: number): boolean | undefined {
  return status === undefined || [401, 408, 425, 429].includes(status)
    ? undefined
    : status >= 400 && status < 500;
}

/** The status received before the adapter rejected the answer. */
export function receivedStatus(error: unknown): number | undefined {
  return (error as { receivedStatus?: number } | null)?.receivedStatus;
}

export async function received(
  read: () => Promise<HttpResult>,
): Promise<HttpResult> {
  try {
    return await read();
  } catch (error) {
    unanswered(error);
    const status = receivedStatus(error);
    if (status === undefined) throw error;
    return { status, body: null };
  }
}

export function requestRefusal(
  send: () => Promise<HttpResult>,
  context: ConformanceRun,
): Promise<HttpResult | false | undefined> {
  const posted = Date.now();
  const expired = () => Date.now() - posted >= context.deadlineMs;
  return readAvailable(
    async () => {
      if (expired()) return undefined;
      const response = await received(send);
      const refused = refusalStatus(response.status);
      return refused === undefined ? undefined : refused && response;
    },
    context,
    posted,
    true,
  );
}

export async function sendAvailable(
  send: () => Promise<HttpResult>,
  context: ConformanceRun,
  card = false,
): Promise<HttpResult> {
  let last: HttpResult | undefined;
  let unknown = false;
  await readAvailable(async () => {
    const answer = await received(send).catch(unanswered);
    if (answer) last = answer;
    if (
      !answer ||
      refusalStatus(answer.status) === undefined ||
      answer.status >= 500 ||
      (card &&
        unknown &&
        answer.status === 409 &&
        (answer.body as { code?: string } | null)?.code !== "refused")
    ) {
      unknown = true;
      return undefined;
    }
    return true;
  }, context);
  if (!last) throw new Error("No answer from conformance send");
  return last;
}

export function readResponse(
  read: () => Promise<HttpResult>,
  context: ConformanceRun,
  readable: (body: unknown) => boolean,
  posted?: number,
): Promise<HttpResult | undefined> {
  return readAvailable(
    async () => {
      const response = await read();
      const status = readStatus(response.status);
      return status === false || (status && readable(response.body))
        ? response
        : undefined;
    },
    context,
    posted,
  );
}
