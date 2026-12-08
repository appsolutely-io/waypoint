/** The failure a run reports when a host gives an empty, . or .. id. */
export const CONVERSATION_ID_FAILURE = "conversation id";

class RefusedConversationId extends Error {}

/** Adds the conversation id failure once when a check stopped on one. */
export function noteRefusedId(error: unknown, failures: string[]): void {
  if (
    error instanceof RefusedConversationId &&
    !failures.includes(CONVERSATION_ID_FAILURE)
  )
    failures.push(CONVERSATION_ID_FAILURE);
}

// A host chooses its conversation ids, so each is encoded as one path
// segment, and a slash, hash, query mark or percent sign in it cannot
// change which path is asked. An id of . or .. would still be read as a
// dot segment, encoded or not (%2E counts as a dot), and an empty id names
// the conversation collection, so these are refused.
export function conversationPath(
  conversationId: string,
  resource?: "messages" | "replies" | "stream",
): string {
  if (
    conversationId === "" ||
    conversationId === "." ||
    conversationId === ".."
  )
    throw new RefusedConversationId("Conformance conversation id refused");
  const path = `/conversations/${encodeURIComponent(conversationId)}`;
  return resource === undefined ? path : `${path}/${resource}`;
}

// An EventSource cannot set headers, so a stream is bound in its query.
export function streamPath(conversationId: string, agreement?: string): string {
  const path = conversationPath(conversationId, "stream");
  return agreement === undefined
    ? path
    : `${path}?waypointAgreement=${encodeURIComponent(agreement)}`;
}

const STREAM_PATH = /^\/conversations\/[^/?#]+\/stream(?:\?|$)/;

/** Whether a path, as the runner builds it, names a conversation stream. */
export function isStreamPath(path: string): boolean {
  return STREAM_PATH.test(path);
}
