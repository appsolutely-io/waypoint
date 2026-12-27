import type { IncomingMessage, ServerResponse } from "node:http";
import type { Message, Block, Problem } from "@appsolutely-io/waypoint";

export const CONVERSATION_ID: string;
export interface ReplyTurn {
  content?: string;
  blocks?: Block[];
  problem?: Problem;
}
export function createChatHandler(options?: {
  allowedHosts?: readonly string[];
  allowedOrigins?: readonly string[];
  reply?: (
    message: Message,
    context: { signal: AbortSignal },
  ) =>
    | ReplyTurn
    | AsyncIterable<string>
    | Promise<ReplyTurn | AsyncIterable<string>>;
}): {
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
  close(): Promise<void>;
};
