import type { ReplyMessage } from "../protocol/generated";

export function messageReply(
  protocol: string,
  value: Pick<ReplyMessage, "clientMessageId" | "content" | "attachments">,
): ReplyMessage {
  return {
    ...value,
    kind: "message",
    protocol,
    clientReplyId: `message-${value.clientMessageId}`,
  };
}
