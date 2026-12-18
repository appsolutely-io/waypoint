import type { Ref } from "react";
import type { WaypointClient } from "../../src/index";
import type {
  MessageDestination,
  MessageNavigationCode,
  MessageNavigationOptions,
  MessageNavigationResult,
  WaypointChatHandle,
  WaypointChatProps,
} from "../../src/react/index";

function navigationPublicTypes(
  client: WaypointClient,
  handle: WaypointChatHandle,
  ref: Ref<WaypointChatHandle>,
): Promise<MessageNavigationResult> {
  const signal: AbortSignal | undefined = client.signal;
  const destination: MessageDestination = {
    version: 1,
    conversationId: "conversation",
    messageId: "message",
  };
  const options: MessageNavigationOptions = {
    focus: "message",
    signal,
    timeoutMs: 1,
  };
  const props: WaypointChatProps = { ref };
  void props;
  // @ts-expect-error The public lifetime is readonly.
  client.signal = signal;
  // @ts-expect-error Destination versions are not open numeric values.
  const unsupported: MessageDestination = { ...destination, version: 2 };
  // @ts-expect-error Focus choices are explicit.
  const invalid: MessageNavigationOptions = { focus: "composer" };
  void unsupported;
  void invalid;
  return handle.navigateToMessage(destination, options);
}
const codes: readonly MessageNavigationCode[] = [
  "invalid-destination",
  "wrong-conversation",
  "unavailable",
  "cancelled",
  "superseded",
  "interrupted",
  "timeout",
  "detached",
  "disposed",
  "client-changed",
];
void navigationPublicTypes;
void codes;
