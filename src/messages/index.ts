// The text of the keys the renderer-neutral hooks return, for a host that
// draws its own UI: a formatter over the catalogue the host imports for its
// language (`./messages/en`, `./messages/zh-Hans`). No React, no DOM. The
// web chat formats its own text and loads its catalogues itself.
import { IntlMessageFormat } from "intl-messageformat";
import type { FormatMessage, MessageKey } from "../react/i18n";
import { intlLocale } from "../react/intl-locale";
import { deprecatedMessage, missingMessage } from "../react/missing-message";

/** A language's text, by message key, as a locale entry exports it. */
export type Catalogue = Readonly<Partial<Record<MessageKey, string>>>;

/**
 * A formatter for one language: ICU messages from `catalogue`, with that
 * locale's plural rules. A key the catalogue lacks shows as the key itself;
 * in development it is also reported once as a console warning, so a host
 * finds the gap. The web chat's formatter does the same.
 */
export function createFormatter(
  locale: string,
  catalogue: Catalogue,
): FormatMessage {
  const intl = intlLocale(locale, /^zh/i.test(locale));
  const cache = new Map<MessageKey, IntlMessageFormat>();
  return (key, values) => {
    const text = catalogue[key];
    if (text === undefined) return missingMessage(locale, key);
    deprecatedMessage(locale, key);
    let format = cache.get(key);
    if (!format) cache.set(key, (format = new IntlMessageFormat(text, intl)));
    return String(format.format(values));
  };
}
export { stepName } from "../react/step-name";
export type { PlanLabels } from "../react/step-name";
export type {
  FormatMessage,
  MessageKey,
  MessageValues,
  english,
} from "../react/i18n";
export type {
  DeprecatedRecoveryMessageKey,
  RecoveryCatalogue,
  RecoveryMessageKey,
} from "../react/recovery-messages";
export type {
  ConfirmationCatalogue,
  ConfirmationMessageKey,
} from "../react/confirmation-messages";
export type { BlockCatalogue, BlockMessageKey } from "../react/block-messages";
export type { ReplyCatalogue, ReplyMessageKey } from "../react/reply-messages";
export type {
  ProblemCatalogue,
  ProblemMessageKey,
} from "../react/problem-messages";
export type { FormCatalogue, FormMessageKey } from "../react/form-messages";
export type {
  ComposerCatalogue,
  ComposerMessageKey,
} from "../react/composer-messages";
