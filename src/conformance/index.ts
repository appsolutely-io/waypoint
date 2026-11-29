import type { Block, Problem } from "../protocol/generated";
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
export type HttpRequest = (
  path: string,
  init?: HttpInit,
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
   * How long the client id check waits for the posted message's stored
   * copy, in ms from the post's response: a bound of the check, not of
   * the protocol. Defaults to 5000.
   */
  clientIdDeadlineMs?: number;
  /** How often the client id check reads the conversation, in ms. Defaults to 250. */
  clientIdPollMs?: number;
  /**
   * The conversation stream, read as SSE. With it the client id check also
   * checks the user starts the host streams for its message; without it,
   * or when it rejects or does not answer within `clientIdDeadlineMs`,
   * the check reads only.
   */
  stream?: ConformanceStream;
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
