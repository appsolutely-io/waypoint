import type { Capability } from "../protocol/index";

export const CONFORMANCE_CAPABILITIES = {
  plans: "plans",
  forms: "form-fill",
  replyStop: "reply-stop",
  widgets: "widgets",
  clientMessageIds: "client-message-ids",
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
/**
 * Reads only: the runner opens no stream, so the id a host must carry on
 * each `message.start` it streams for the message is not checked.
 */
export const CLIENT_ID_SCENARIO = "client message ids";
/** The content of the client id check's message, posted by no other check. */
export const CLIENT_ID_CHECK_CONTENT = "Client id check";
export const CAPABILITY_SCENARIOS = {
  [CONFORMANCE_CAPABILITIES.plans]: Object.values(PLAN_SCENARIOS),
  [CONFORMANCE_CAPABILITIES.forms]: Object.values(FORM_SCENARIOS),
  [CONFORMANCE_CAPABILITIES.replyStop]: [REPLY_STOP_SCENARIO],
  [CONFORMANCE_CAPABILITIES.widgets]: [],
  [CONFORMANCE_CAPABILITIES.clientMessageIds]: [CLIENT_ID_SCENARIO],
};
