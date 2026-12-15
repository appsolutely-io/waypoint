import type { FormatMessage } from "./i18n";

export let problemMessagesReady: boolean = true;

export function scopeProblemMessages(
  format: FormatMessage,
  ready: boolean,
): FormatMessage {
  return (key, values) => {
    const previous = problemMessagesReady;
    // A synchronous host delegate must carry its caller's snapshot too.
    problemMessagesReady = ready;
    try {
      return format(key, values);
    } finally {
      problemMessagesReady = previous;
    }
  };
}
