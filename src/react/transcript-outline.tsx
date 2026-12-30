import {
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { Message, OutlineMessage } from "../protocol/generated";
import { context } from "./provider-context";
import { useOwnedValue } from "./headless";
import { senderName } from "./sender";
import { foldForSearch, SearchIndex } from "./outline-search";
export type TranscriptEntry = Message | OutlineMessage;
export interface OutlineContentProps {
  messages: readonly TranscriptEntry[];
  excerpts: readonly (string | undefined)[];
  anchor: (messageId: string) => string;
  open: boolean;
  onNavigate: (messageId: string) => void;
  query: string;
  onQuery: (query: string) => void;
  owner: string;
  visibilityUnknown: boolean;
  markdownModule?: typeof import("./markdown");
  markdownPending: boolean;
  visibleOf: (
    message: Message,
    markdown: typeof import("./markdown"),
  ) => string;
  requestMarkdown: () => void;
}
// Shown in the place of the excerpt while formatting, then split around.
const EXCERPT_SLOT = "\u{E000}";
// How long the outline's filter waits for typing to pause.
const FILTER_DELAY_MS = 150;
const noSubscription = () => () => {};
const noVersion = () => 0;
export default function OutlineContent({
  listId,
  messages,
  excerpts,
  anchor,
  open,
  onNavigate,
  query,
  onQuery,
  owner,
  visibilityUnknown,
  markdownModule,
  markdownPending,
  visibleOf,
  requestMarkdown,
}: OutlineContentProps & { listId: string }) {
  const provider = context();
  const { format: t, primitives, lang } = provider;
  const Field = primitives.input;
  const statusId = `outline-status-${useId()}`;
  // The filter reads each message's whole visible text, folded once per
  // source in idle slices while the outline is open.
  const search = useOwnedValue(owner, () => new SearchIndex<TranscriptEntry>());
  const searchSourceOf = (message: TranscriptEntry): unknown =>
    "revision" in message
      ? message.text
      : visibilityUnknown
        ? message
        : message.content;
  // The raw source is not what a loaded message shows while the parser is on
  // its way, so that text waits rather than list the message for markup the
  // parser hides. The host's own text, and the plain text of a message not
  // loaded yet, need no parser.
  const searchWaits = markdownPending && !visibilityUnknown;
  const searched = useMemo(
    () =>
      messages.map((message) => ({
        id: message.id,
        source:
          "revision" in message
            ? message.text
            : visibilityUnknown
              ? message
              : message.content,
        message,
        waits: searchWaits && !("revision" in message),
      })),
    [messages, visibilityUnknown, searchWaits],
  );
  // Its inputs: each message's version (its source), the chat's language,
  // the parser being ready and what it is told. The host's excerpt is read
  // once per message object, not per function identity, so an inline
  // function does not rebuild the index on every render.
  search.sync(
    owner,
    [
      visibilityUnknown,
      Boolean(provider.messageExcerpt),
      markdownModule,
      provider.markdownImages?.origin,
      provider.markdownImages?.cacheKey ?? provider.markdownImages?.allow,
      Boolean(provider.markdownImages?.allow),
      provider.extraUrlSchemes?.join(" "),
      provider.lang,
    ],
    searched,
    (message) =>
      foldForSearch(
        "revision" in message
          ? message.text
          : visibilityUnknown
            ? (provider.messageExcerpt?.(message) ?? "")
            : markdownModule
              ? visibleOf(message, markdownModule)
              : message.content,
        provider.lang,
      ),
  );
  useEffect(() => {
    if (!open) return;
    if (searchWaits) requestMarkdown();
    search.start();
  });
  useEffect(() => (open ? () => search.stop() : undefined), [open, search]);
  // The filter applies once typing pauses; clearing it applies at once.
  const [applied, apply] = useState(query);
  useEffect(() => {
    const timer = setTimeout(() => apply(query), FILTER_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query]);
  const folded =
    open && query.trim() && applied.trim() ? foldForSearch(applied, lang) : "";
  // While filtering, each slice of texts made shows the matches it adds.
  useSyncExternalStore(
    folded ? search.subscribe : noSubscription,
    folded ? search.snapshot : noVersion,
    noVersion,
  );
  const shown = open
    ? messages.flatMap((message, index) =>
        !folded ||
        search.textOf(message.id, searchSourceOf(message))?.includes(folded)
          ? [{ message, index }]
          : [],
      )
    : [];
  const searching = Boolean(folded) && !search.complete();
  return (
    <>
      {open ? (
        <div data-outline-filter="" data-wp-owned="">
          <Field
            type="search"
            label={t("chat.outlineFilter")}
            value={query}
            onChange={onQuery}
            describedBy={statusId}
          />
          {/* How many match, said as the filter changes. */}
          <p id={statusId} role="status" data-wp-owned="">
            {!folded
              ? null
              : searching
                ? t("chat.outlineSearching")
                : t("chat.outlineMatches", { count: shown.length })}
          </p>
        </div>
      ) : null}
      {/* No markers: each label says its position. The role keeps the list
          a list where list-style none would drop it. */}
      <ol id={listId} hidden={!open} role="list" data-wp-owned="">
        {open
          ? shown.map(({ message, index }) => {
              const values = {
                role: senderName(message, t),
                position: index + 1,
              };
              const text = excerpts[index];
              const parts =
                text === undefined
                  ? undefined
                  : t("chat.outlineItem", {
                      ...values,
                      excerpt: EXCERPT_SLOT,
                    }).split(EXCERPT_SLOT);
              return (
                <li key={message.id} data-wp-owned="">
                  <a
                    href={`#${anchor(message.id)}`}
                    data-outline-link={message.id}
                    onClick={(event) => {
                      event.preventDefault();
                      onNavigate(message.id);
                    }}
                    data-wp-owned=""
                  >
                    {!parts ? (
                      t("chat.outlineItemPlain", values)
                    ) : parts.length === 2 ? (
                      <>
                        {parts[0]}
                        <bdi data-wp-owned="">{text}</bdi>
                        {parts[1]}
                      </>
                    ) : (
                      // A host format that dropped or repeated the excerpt
                      // still keeps it isolated.
                      <bdi data-wp-owned="">
                        {t("chat.outlineItem", { ...values, excerpt: text! })}
                      </bdi>
                    )}
                  </a>
                </li>
              );
            })
          : null}
      </ol>
    </>
  );
}
