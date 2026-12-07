// A host chooses its conversation ids, so each is encoded as one path
// segment: a slash or a hash in it must not change which path is asked.
export function conversationPath(
  conversationId: string,
  resource?: "messages" | "replies" | "stream",
): string {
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
