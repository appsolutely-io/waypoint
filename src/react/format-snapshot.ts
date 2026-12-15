import type { FormatMessage } from "./i18n";

export function scopeProblemMessages(
  format: FormatMessage,
  ready: boolean,
): FormatMessage {
  if (ready) return format;
  // Shared sentences wait for this display's snapshot; Refresh is eager.
  return (key, values) =>
    key.startsWith("chat.problem.") && key !== "chat.problem.refresh"
      ? ""
      : format(key, values);
}
