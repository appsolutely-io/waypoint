import type { Block, MessageAttachment, Problem } from "../protocol/generated";
import type { ScopeSignal } from "../core/scope";
export interface HttpResult {
  status: number;
  body: unknown;
}
export interface HttpInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}
/** What the conformance runner passes a request beside its `HttpInit`. */
export interface HttpRequestOptions {
  /**
   * Aborts when the runner gives up on the request, at its request or run
   * time limit (a standard AbortSignal). A request function should stop the
   * request then; the runner stops waiting for it either way.
   */
  signal?: ScopeSignal;
}
/**
 * Sends one request. For a conformance run, once a status was received it
 * resolves with that status, with `body: null` when the body is empty or
 * cannot be read. It rejects when no answer was received, allowing retries.
 * Refused redirects instead follow the marker contract in
 * [Host conformance checks](../../README.md#conformance-redirects).
 */
export type HttpRequest = (
  path: string,
  init?: HttpInit,
  options?: HttpRequestOptions,
) => Promise<HttpResult>;
/**
 * Opens the stream at `path` with `init.headers`, resolving once the host
 * answers with the stream's text as it arrives, until `init.signal`
 * aborts (a standard AbortSignal). Rejects when the stream cannot be
 * opened.
 */
export type ConformanceStream = (
  path: string,
  init: { headers: Record<string, string>; signal: ScopeSignal },
) => Promise<AsyncIterable<string>>;
export interface ConformanceAuthOptions {
  headers?: Record<string, string>;
  authenticate?(
    session: unknown,
  ): Record<string, string> | Promise<Record<string, string>>;
}
export interface ConformanceConfig extends ConformanceAuthOptions {
  baseUrl: string;
  request: HttpRequest;
  profile?: "admin-host" | "app-host";
  noStepUp?: boolean;
  /**
   * How long repeated state reads may wait, in ms from the start of their
   * observation window. Also bounds repeats of a refused request whose answer
   * is unknown, counted from its first send. A check bound, not a protocol
   * deadline. Defaults to 5000.
   */
  clientIdDeadlineMs?: number;
  /** Interval between repeated reads, in ms. Defaults to 250. */
  clientIdPollMs?: number;
  /**
   * How long the runner waits for any one HTTP request to answer, in
   * ms, before it aborts it and fails the run with `request time limit`.
   * Defaults to 10000.
   */
  requestTimeoutMs?: number;
  /**
   * How long the whole run may take, in ms. At the limit the runner aborts
   * every request still open and returns what it found, failing with
   * `run time limit`. Defaults to 600000, guarding against a run that never
   * ends rather than measuring speed; bounded storage and refused-step checks
   * can require repeated requests.
   */
  runTimeoutMs?: number;
  /**
   * The conversation stream, read as SSE. With it the client id check also
   * checks the user starts the host streams for its message. A missing option,
   * rejection or opening timeout (`clientIdDeadlineMs`) puts stream checks
   * in `skipped`; authoritative reads still run.
   */
  stream?: ConformanceStream;
  /**
   * One file reference the host's store already holds, stored by whatever
   * means the host's own tests use: the runner has no upload port. With it,
   * a host that negotiates `attachment-only-messages` and
   * `client-message-ids` is checked to take a message with empty content
   * that carries the file and to return the file in its reads; without it
   * the check is skipped. The command-line runner has no such hook.
   */
  attachmentReference?(): MessageAttachment | Promise<MessageAttachment>;
}
export interface ConformanceResult {
  passed: boolean;
  failures: string[];
  scenarios: string[];
  skipped?: string[];
}
/** The problem a failed load of the conformance code rejects with. */
export const CONFORMANCE_UNAVAILABLE = {
  code: "retryable",
  id: "conformance-load",
} as const satisfies Problem;
// The runners are host verification tools; their code loads on first use,
// outside the core bundle. A failed load keeps nothing, so a later call
// loads again.
const load = async () => {
  try {
    return await import("./run");
  } catch {
    throw { ...CONFORMANCE_UNAVAILABLE };
  }
};
export async function runConformance(
  config: ConformanceConfig,
): Promise<ConformanceResult> {
  return (await load()).runConformance(config);
}
export async function runPlanConformance(
  request: HttpRequest,
  options?: ConformanceAuthOptions,
): Promise<ConformanceResult> {
  return (await load()).runPlanConformance(request, options);
}
export async function runFormFillConformance(
  request: HttpRequest,
  options?: ConformanceAuthOptions,
): Promise<ConformanceResult> {
  return (await load()).runFormFillConformance(request, options);
}
export type ConformanceBlock = Block;
