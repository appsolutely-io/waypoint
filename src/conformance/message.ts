import type { Message, ReplyMessage } from "../protocol/generated";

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

export function isStoredMessage(
  message: Pick<Message, "role" | "clientMessageId" | "content">,
  sent: Pick<ReplyMessage, "clientMessageId" | "content">,
): boolean {
  return (
    message.role === "user" &&
    (message.clientMessageId === sent.clientMessageId ||
      message.content === sent.content)
  );
}
