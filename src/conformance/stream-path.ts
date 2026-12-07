// An EventSource cannot set headers, so a stream is bound in its query.
export function streamPath(conversationId: string, agreement?: string): string {
  return `/conversations/${conversationId}/stream${
    agreement === undefined
      ? ""
      : `?waypointAgreement=${encodeURIComponent(agreement)}`
  }`;
}

const STREAM_PATH = /^\/conversations\/[^/?]+\/stream(?:\?|$)/;

/** Whether a path, as the runner builds it, names a conversation stream. */
export function isStreamPath(path: string): boolean {
  return STREAM_PATH.test(path);
}
