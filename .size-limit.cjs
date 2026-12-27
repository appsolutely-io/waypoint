// Bundle size limits, checked by `npm run size`. The build's metafile adds
// a budget for each shared lazy chunk and refuses a build with an ESM
// browser output no budget measures.
const { withSharedChunks } = require("./scripts/size-budgets.cjs");
const budgets = [
  {
    name: "core with lazy recovery",
    path: "dist/index.js",
    // Reachable reply recovery and frame reconciliation remain covered by the deduplicated aggregate guard, which also counts the
    // attachments' lazy upload chunk — the upload of a message's files, and the settle it leaves on the conversation it started in
    // when that conversation moves on — and the reply steps a host runs.
    // Measured with Node 22's zlib on the lockfile install: 36,740 B;
    // add 5% and round up to 100 B.
    limit: "38.6 KB",
    gzip: true,
    brotli: false,
    ignore: [
      "./conversation-pages-*",
      "../conversation-pages-*",
      "./flow-parser.js",
      "./flow-parser-*",
      "./form-session.js",
      "./form-session-*",
      "./conformance.js",
      "./conformance-*",
    ],
  },
  {
    name: "core",
    path: "dist/index.js",
    // Synchronous reply state, recovery eligibility, frame reconciliation, cancellation ownership, the host-run reply steps and the
    // composer attachments — the row's references, the upload at send time, the pick-time policy, the shape rule a restored row is
    // validated with, the guards around the upload and the release of the staged bytes — belong to every core consumer, as does the
    // send that settles where it started: it resolves once its row is queued, refuses an over-limit message under its own id before
    // the middleware runs, and leaves a withdrawn message's file names on its restored item. Under client-message-ids every
    // send waits for its reply: its entry, its state from each read, Keep waiting and Retry for it, and the one reply request
    // at a time. The protected plan gate compares a same-revision record by content, and an answered retry of a lost
    // confirmation clears its own in-doubt problem.
    // A Stop the host definitely refused settles against its own press, and its freeze ends at the read that catches up.
    // Measured on the lockfile install with Node 22's zlib, as CI measures it: 27,347 B
    // when the limit last changed; add 5% and round up to 100 B.
    limit: "28.8 KB",
    gzip: true,
    brotli: false,
    ignore: [
      "./conversation-pages-*",
      "../conversation-pages-*",
      "./flow-parser.js",
      "./flow-parser-*",
      "./form-session.js",
      "./form-session-*",
      "./conformance.js",
      "./conformance-*",
      "./intent.js",
      "./intent-*",
      "./on-demand.js",
      "./on-demand-*",
      "./version-display.js",
      "./stream-reads.js",
      "./stream-reads-*",
      "./storage-commit.js",
      "./storage-commit-*",
      "./attachment-upload.js",
      "./attachment-upload-*",
      "./frame-decoder.js",
      "./frame-decoder-*",
    ],
  },
  {
    name: "lazy intent client",
    path: "dist/intent.js",
    // Complete reply validation measures 4,690 B on Node 22;
    // add 5% and round up to 100 B.
    limit: "5.0 KB",
    gzip: true,
    brotli: false,
  },
  {
    name: "lazy client actions",
    path: "dist/on-demand.js",
    // Host failure observation joins scoped recovery and other optional client actions behind the on-demand entry.
    // Node 22 maximum across lockfile/lowest peers: 4,211 B.
    limit: "4250 B",
    gzip: true,
    brotli: false,
  },
  {
    name: "lazy version display",
    path: "dist/version-display.js",
    // Node 22 measurement: 1,722 B; add 5% and round up to 100 B.
    limit: "1.9 KB",
    gzip: true,
    brotli: false,
  },
  {
    name: "lazy stream reads",
    path: "dist/stream-reads.js",
    limit: "1 KB",
    gzip: true,
    brotli: false,
  },
  {
    name: "lazy frame decoder",
    path: "dist/frame-decoder.js",
    // Measured with Node 22's zlib (356 B), plus 3%, rounded down.
    limit: "366 B",
    gzip: true,
    brotli: false,
  },
  {
    name: "lazy storage commit",
    path: "dist/storage-commit.js",
    limit: "1 KB",
    gzip: true,
    brotli: false,
  },
  {
    name: "lazy attachment upload",
    path: "dist/attachment-upload.js",
    // The chunk carries the upload of a message's files and the settle an
    // abandoned upload leaves on its own conversation, which goes through
    // the shared committed write and reports a write that failed; the
    // commit code it loads on demand is measured by its own budget and
    // left out here, as every other lazy chunk leaves out such pieces.
    // Node 22 maximum across lockfile/lowest peers: 1,209 B.
    limit: "1250 B",
    gzip: true,
    brotli: false,
    ignore: ["./storage-commit.js", "./storage-commit-*", "./chunk-*"],
  },
  {
    name: "lazy conformance runners",
    path: "dist/conformance.js",
    // Authenticated sessions, safe adapter failures, negotiated scenario
    // selection and the bounded client id check, with its read of the
    // stream's user starts, stay in the opt-in runner, as do the request
    // and run time limits, the agreement checks and the refusal of a
    // conversation id that would change the path asked.
    // Node 22 lockfile install when the limit last changed: 8,202 B; add 5%
    // and round up to 100 B. Lowest peers measure the same: the runner
    // imports no peer dependency.
    limit: "8.7 KB",
    gzip: true,
    brotli: false,
  },
  {
    name: "lazy form session",
    path: "dist/form-session.js",
    limit: "2 KB",
    gzip: true,
    brotli: false,
  },
  {
    name: "lazy YAML parser",
    path: "dist/flow-parser.js",
    limit: "15 KB",
    gzip: true,
    brotli: false,
  },
  {
    name: "react",
    path: "dist/react/index.js",
    // Reply recovery, host activity, named senders, notice rows, paged navigation and, under client-message-ids, the
    // awaited-reply feed with its placeholder retain synchronous UI behavior.
    // The words for a part that could not be loaded must load with the chat.
    // Node 22 lockfile install when the limit last changed: 54,821 B. The
    // limit is a chosen ceiling with room for further synchronous UI, not
    // the measurement plus 5%. Lowest peers measure the same: the entry's
    // only peer import is react, which this budget ignores.
    limit: "64 KB",
    gzip: true,
    brotli: false,
    ignore: [
      "./conversation-pages-*",
      "../conversation-pages-*",
      "react",
      "react-dom",
      "../markdown-*",
      "./markdown-*",
      "../recovery-panel-*",
      "./recovery-panel-*",
      "../confirmation-view-*",
      "./confirmation-view-*",
      "../blocks-*",
      "./blocks-*",
      "../form-extras-*",
      "./form-extras-*",
      "../composer-attachments-*",
      "./composer-attachments-*",
      "../flows-panel-*",
      "./flows-panel-*",
      "../reply-controls-*",
      "./reply-controls-*",
      "../message-actions-*",
      "./message-actions-*",
      "../message-navigation-*",
      "./message-navigation-*",
      "../transcript-outline-*",
      "./transcript-outline-*",
    ],
  },
  {
    name: "hooks",
    path: "dist/hooks/index.js",
    // Renderer-neutral reply presentations share recovery eligibility and host-activity decisions with the web UI.
    // A refused Stop's Problem is worded and offers Refresh here too.
    // Node 22 lockfile install when the limit last changed: 7,142 B;
    // add 5% and round up to 100 B.
    limit: "7.5 KB",
    gzip: true,
    brotli: false,
    ignore: ["react"],
  },
  {
    name: "messages",
    path: "dist/messages/index.js",
    // The formatter a host without the web chat formats keys with, and the
    // ICU runtime it needs. Measured (12,244 B), plus 3%, rounded down.
    limit: "12.611 kB",
    gzip: true,
    brotli: false,
  },
  {
    name: "messages en",
    path: "dist/messages/en/index.js",
    // English reply recovery, host activity and named-sender/notice text is available to renderer-neutral hosts,
    // and its messages carry one text per outcome for a message's files: what the site asked to wait for, what never
    // reached it, what is gone for good, and the step after a failed read, and the Sent mark on a sent message. The
    // navigation status texts (loading, shown, could not be shown, timed out) measured 6,125 B with Node 22's zlib
    // as CI measures it; the limit is the owner-approved ceiling above that.
    limit: "6.5 KB",
    gzip: true,
    brotli: false,
  },
  {
    name: "messages zh-Hans",
    path: "dist/messages/zh-Hans/index.js",
    // Simplified Chinese reply recovery, host activity and named-sender/notice text matches the English catalogue, and its
    // composer adds the words for a file that arrived too late and for the files a withdrawn message names to pick again.
    // Node 22 lockfile install when the limit last changed: 6,869 B; add 5%
    // and round up to 100 B.
    limit: "7.3 KB",
    gzip: true,
    brotli: false,
  },
  {
    name: "lazy markdown",
    path: "dist/markdown-*.js",
    // Measured with Node 22's zlib: 43.40 kB with the supported GFM
    // (tables, strikethrough, task lists, autolinks) parsed in it. The limit
    // is 10% above an earlier 43.12 kB.
    limit: "47.4 KB",
    gzip: true,
    brotli: false,
    ignore: ["react", "react-dom"],
  },
  {
    name: "lazy blocks",
    path: "dist/blocks-*.js",
    // The plan steps, the required-field and empty-answer rules, the value
    // formatting, form fill values, an answered card's chosen answer and
    // their messages ship in this chunk, not the entry. Measured with Node
    // 22's zlib: 2.22 kB. The limit is 10% above an earlier 2.64 kB.
    limit: "2.9 KB",
    gzip: true,
    brotli: false,
    ignore: ["react", "react-dom", "./chunk-*"],
  },
  {
    name: "lazy composer attachments",
    path: "dist/composer-attachments-*.js",
    // A pick that settles after the conversation changed says only what it
    // dropped, a form under a read counts as gone, and the attach button's
    // state is described by the picker's status region.
    // Node 22 lockfile install when the limit last changed: 2,207 B; add
    // 5% and round up to 100 B. Lowest peers measure the same: the chunk's
    // only peer import is react, which this budget ignores.
    limit: "2.4 KB",
    gzip: true,
    brotli: false,
    ignore: ["react", "react-dom", "./chunk-*"],
  },
  {
    name: "lazy form extras",
    path: "dist/form-extras-*.js",
    // Suggestions, fill reverts, the popup's status, generation,
    // attachments, and binding popup operations to the visit and request
    // they started in. Measured with Node 22's zlib: 5.80 kB. The chunk
    // imports shared chunks by hashed file name, so its size moves by a few
    // bytes whenever an unrelated shared chunk changes; the limit keeps
    // about 200 B of room for that.
    limit: "6 KB",
    gzip: true,
    brotli: false,
    ignore: ["react", "react-dom", "./chunk-*"],
  },
  {
    name: "lazy flows panel",
    path: "dist/flows-panel-*.js",
    limit: "3 KB",
    gzip: true,
    brotli: false,
    ignore: ["react", "react-dom", "./chunk-*"],
  },
  {
    name: "lazy reply controls",
    path: "dist/reply-controls-*.js",
    // Independent recovery and host-activity controls retain their focus handoffs in the optional reply chunk; the host's
    // words move to assistive technology while the feed shows them, and Retry waits for a reply request in flight.
    // Node 22 maximum across lockfile/lowest peers: 1,714 B;
    // add 5% and round up to 100 B.
    limit: "2.0 KB",
    gzip: true,
    brotli: false,
    ignore: ["react", "react-dom", "./chunk-*"],
  },
  {
    name: "lazy transcript outline",
    path: "dist/transcript-outline-*.js",
    // The filter, count, list and idle search index load on opening.
    // Node 22 measures 2.09 kB; allow 5%, rounded up to 100 B.
    limit: "2.2 KB",
    gzip: true,
    brotli: false,
    ignore: ["react", "react-dom", "./chunk-*"],
  },
  {
    name: "lazy message navigation",
    path: "dist/message-navigation-*.js",
    // Destination admission, loading and reveal run only after a host call.
    // Node 22 measures 1,169 B; add 10% and round up to 100 B.
    limit: "1.3 KB",
    gzip: true,
    brotli: false,
    ignore: ["react", "react-dom", "./chunk-*"],
  },
  {
    name: "lazy message actions",
    path: "dist/message-actions-*.js",
    // Host-selected regeneration shares message actions and their scoped recovery guard.
    // Node 22 maximum across lockfile/lowest peers: 1,703 B.
    limit: "1750 B",
    gzip: true,
    brotli: false,
    ignore: ["react", "react-dom", "./chunk-*"],
  },
  {
    name: "lazy recovery panel",
    path: "dist/recovery-panel-*.js",
    // A repeated alert, or one that ends without a restore, keeps focus's
    // way back to where the user was before the first alert.
    // Node 22 lockfile install when the limit last changed: 8,012 B; add
    // 5% and round up to 100 B. Lowest peers measure the same: the chunk's
    // only peer import is react, which this budget ignores.
    limit: "8.5 KB",
    gzip: true,
    brotli: false,
    ignore: ["react", "react-dom", "./chunk-*"],
  },
  {
    name: "lazy confirmation",
    path: "dist/confirmation-view-*.js",
    limit: "3 KB",
    gzip: true,
    brotli: false,
    ignore: ["react", "react-dom", "./chunk-*"],
  },
  {
    name: "styles",
    path: "dist/styles.css",
    limit: "8 KB",
    gzip: true,
    brotli: false,
  },
  {
    name: "browser",
    path: "dist/browser/index.js",
    // Browser platform, HTTP and storage adapters measure 3,309 B on Node 22.
    limit: "3500 B",
    gzip: true,
    brotli: false,
  },
  {
    name: "neutral skin",
    path: "dist/skin-default/index.js",
    limit: "2 KB",
    gzip: true,
    brotli: false,
  },
  {
    name: "antd skin",
    path: "dist/skin-antd/index.js",
    // The skin's own code, measured with Node 22's zlib as CI measures it,
    // plus 10%, rounded down: 3,498 B measured, with the button that keeps
    // antd's control height.
    limit: "3.847 kB",
    gzip: true,
    brotli: false,
    // dayjs is antd's own dependency, shipped by every antd host; the skin
    // only builds the dayjs value antd's DatePicker takes. It is also in
    // waypoint's dependencies, and dist keeps it an external import.
    ignore: ["react", "react-dom", "antd", "dayjs"],
  },
  {
    name: "testing",
    path: "dist/testing/index.js",
    // The scripted host and React test fixtures include reply recovery, reconciliation and the expanded presentation contracts.
    // Node 22 lockfile install when the limit last changed: 97,899 B; add
    // 5% and round up to 100 B. Lowest peers measure the same: the entry's
    // peer imports are react and @testing-library/react, which this budget
    // ignores, and it does not import antd.
    limit: "102.8 KB",
    gzip: true,
    brotli: false,
    ignore: [
      "./conversation-pages-*",
      "../conversation-pages-*",
      "react",
      "react-dom",
      "@testing-library/react",
      "../stream-reads.js",
      "./stream-reads.js",
      "../storage-commit.js",
      "./storage-commit.js",
      "../frame-decoder.js",
      "./frame-decoder.js",
      "../markdown-*",
      "./markdown-*",
      "../recovery-panel-*",
      "./recovery-panel-*",
      "../confirmation-view-*",
      "./confirmation-view-*",
      "../blocks-*",
      "./blocks-*",
      "../form-extras-*",
      "./form-extras-*",
      "../composer-attachments-*",
      "./composer-attachments-*",
      "../flows-panel-*",
      "./flows-panel-*",
      "../reply-controls-*",
      "./reply-controls-*",
      "../message-actions-*",
      "./message-actions-*",
      "../message-navigation-*",
      "./message-navigation-*",
      "../transcript-outline-*",
      "./transcript-outline-*",
    ],
  },
  {
    name: "schema",
    path: "dist/schema.json",
    limit: "8 KB",
    gzip: true,
    brotli: false,
  },
];
module.exports = withSharedChunks(budgets, {
  dist: "dist",
  // Chunks the build splits out of lazy chunks only, named by hash; each is
  // found by a source module it holds. The lazy chunks that import them
  // leave them out ("./chunk-*"). Each entry records its Node 22
  // measurement and headroom.
  shared: [
    {
      name: "lazy conversation pages",
      source: "src/core/conversation-pages.ts",
      // Paged history loads only when the host provides readPage. Node 22
      // measures 2,233 B at the lowest peers; add 5% and round up to 100 B.
      limit: "2.4 KB",
      gzip: true,
      brotli: false,
      ignore: ["./chunk-*"],
    },
    {
      name: "lazy reply messages",
      source: "src/react/reply-messages.ts",
      // With the Copy failure text: 639 B measured under Node 22; the limit
      // is 3% above it, rounded down.
      limit: "658 B",
      gzip: true,
      brotli: false,
      ignore: ["react", "react-dom", "./chunk-*"],
    },
    {
      name: "lazy block messages",
      source: "src/react/block-messages.ts",
      // With an answered card's texts and a failed step's "It can (not) be
      // tried again": 1,139 B measured; the limit is 5% above it, rounded
      // up to 100 B.
      limit: "1200 B",
      gzip: true,
      brotli: false,
      ignore: ["react", "react-dom", "./chunk-*"],
    },
    {
      name: "lazy value formatting",
      source: "src/react/value.tsx",
      // 383 B measured.
      limit: "394 B",
      gzip: true,
      brotli: false,
      ignore: ["react", "react-dom", "./chunk-*"],
    },
    {
      name: "lazy guarded submit",
      source: "src/react/submit.tsx",
      // 417 B measured; the limit is 3% above an earlier 418 B.
      limit: "430 B",
      gzip: true,
      brotli: false,
      ignore: ["react", "react-dom", "./chunk-*"],
    },
  ],
});
