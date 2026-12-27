import type { Capability } from "../protocol/index";

export const CONFORMANCE_CAPABILITIES = {
  plans: "plans",
  forms: "form-fill",
  replyStop: "reply-stop",
  widgets: "widgets",
  clientMessageIds: "client-message-ids",
  attachmentOnlyMessages: "attachment-only-messages",
} as const satisfies Record<string, Capability>;
export const PLAN_SCENARIOS = {
  run: "plan run",
  refuse: "plan refuse",
} as const;
export const FORM_SCENARIOS = {
  replay: "form creation replay",
  refetch: "form mode survives refetch",
  filtering: "form subject filtering",
  validation: "form values and validation replay",
  sensitive: "form rejects non-low input",
  child: "form child inherits mode and values",
  wrongSubject: "form rejects wrong-subject child",
  general: "form refuses general replies",
} as const;
export const REPLY_STOP_SCENARIO = "reply stop";
export const DROP_STREAM_SCENARIO = "drop then refetch stream";
/**
 * Given a stream, also the id on each user `message.start` the host
 * streams for the message; without one, the reads only.
 */
export const CLIENT_ID_SCENARIO = "client message ids";
export const CLIENT_ID_STREAM_SCENARIO = "client message ids stream";
/** The content of the client id check's message, posted by no other check. */
export const CLIENT_ID_CHECK_CONTENT = "Client id check";
export const COMPATIBILITY_REPLAY_CONTENT = "Compatibility replay check";
export const OPTIMISTIC_REPLAY_CONTENT = "Optimistic replay check";

export function isClientIdCheckContent(value: unknown): boolean {
  return (
    typeof value === "string" &&
    (value === CLIENT_ID_CHECK_CONTENT ||
      value.startsWith(`${CLIENT_ID_CHECK_CONTENT} `))
  );
}
/**
 * Posts a message with empty content and a stored file, and reads until
 * the stored copy carries the file. It needs client-message-ids too, to
 * find the copy, and the file reference `attachmentReference` supplies.
 */
export const ATTACHMENT_ONLY_SCENARIO = "attachment-only message";
export const CAPABILITY_SCENARIOS = {
  [CONFORMANCE_CAPABILITIES.plans]: Object.values(PLAN_SCENARIOS),
  [CONFORMANCE_CAPABILITIES.forms]: Object.values(FORM_SCENARIOS),
  [CONFORMANCE_CAPABILITIES.replyStop]: [REPLY_STOP_SCENARIO],
  [CONFORMANCE_CAPABILITIES.widgets]: [],
  [CONFORMANCE_CAPABILITIES.clientMessageIds]: [CLIENT_ID_SCENARIO],
  [CONFORMANCE_CAPABILITIES.attachmentOnlyMessages]: [ATTACHMENT_ONLY_SCENARIO],
};
