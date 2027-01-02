# Get a chat running

You will run an echo server and a React page, then replace the echo with your own reply.
The package needs Node.js 22 or newer and React/React DOM 19; this Vite 7 recipe needs Node.js 22.12 or newer, npm and a browser.
The `/browser` entry first ships in `0.2.0-next.5`, so this guide needs a version newer than `0.2.0-next.4`.

## Install

In an empty directory, run:

```sh setup
npm init -y
npm pkg set type=module
npm install --save-exact @appsolutely-io/waypoint@next react@19 react-dom@19
npm install --save-dev --save-exact vite@7 typescript@5 @types/node@22 @types/react@19 @types/react-dom@19
```

Releases currently use the `next` tag; pin the exact version, as above, because a pre-release may change shape.

## Run the server

Copy the example that belongs to your installed package (on Windows, copy the same folder in File Explorer):

```sh server
cp -R node_modules/@appsolutely-io/waypoint/examples/getting-started ./getting-started
node getting-started/start.mjs
```

Keep that terminal running. It prints `Chat server: http://127.0.0.1:3001`.
Open <http://127.0.0.1:3001/conversations/getting-started>: the JSON has `id: "getting-started"` and an empty `messages` array.
The root address is not a health check.

## Make your page

In the same directory, create `index.html`:

```html index.html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>My chat</title>
  </head>
  <body>
    <main id="chat"></main>
    <script type="module" src="/main.tsx"></script>
  </body>
</html>
```

Create `main.tsx`:

```tsx main.tsx
/// <reference types="vite/client" />
import React from "react";
import { createRoot } from "react-dom/client";
import {
  createSseTransport,
  createWaypointClient,
} from "@appsolutely-io/waypoint";
import {
  createBrowserHttp,
  createBrowserPlatform,
  createBrowserStorage,
} from "@appsolutely-io/waypoint/browser";
import { WaypointChat } from "@appsolutely-io/waypoint/react";
import "@appsolutely-io/waypoint/styles.css";

const serverId = "local-echo-server";
const accountId = "demo-account";
const http = createBrowserHttp("/api");
const client = createWaypointClient({
  accountId,
  conversationId: "getting-started",
  platform: createBrowserPlatform(),
  transport: createSseTransport(http.request, http.stream),
  storage: createBrowserStorage({
    scope: JSON.stringify([serverId, accountId]),
  }),
});
const container = document.getElementById("chat");
if (!container) throw new Error("Missing chat element");
const view = createRoot(container);
view.render(<WaypointChat client={client} />);
const dispose = () => {
  view.unmount();
  client.dispose();
};
window.addEventListener("pagehide", (event) => {
  if (!event.persisted) dispose();
});
import.meta.hot?.dispose(dispose);
```

Browser storage keeps your draft across reloads; its scope identifies both the server and account ([storage rules](browser-adapters.md#storage)).

Create `vite.config.ts`:

```ts vite.config.ts
import { defineConfig } from "vite";

export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: process.env.CHAT_SERVER_URL ?? "http://127.0.0.1:3001",
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
});
```

The object proxy keeps the page and requests on one origin; keep `changeOrigin` unset.
`CHAT_SERVER_URL` is optional, for an example server running at another address.

## Send a message

Open a second terminal in the same directory:

```sh page
npx vite
```

Open <http://127.0.0.1:5173>. You should see “Start a conversation”.
Type `Hello` in **Message**, then press **Send**. Your message appears, followed by `Echo: Hello` as the reply arrives.

If the server is down, startup shows “The site is unavailable right now. Try again.”; start it in the first terminal.
If startup shows that text and the server terminal says `Origin ... refused`, restore the proxy above without `changeOrigin`; see [server limits](browser-adapters.md#example-server-limits).
If the chat has plain or misplaced controls, check the `styles.css` import; a misspelled import instead makes Vite show an import error.

## Use your reply

Stop the example server with Ctrl+C. Replace `getting-started/start.mjs` with:

```js getting-started/start.mjs
import { createServer } from "node:http";
import { createChatHandler } from "./server.mjs";

const service = createChatHandler({
  reply(message) {
    return { content: `You wrote: ${message.content}` };
  },
});
const server = createServer((req, res) => {
  void service.handle(req, res);
});
const close = async () => {
  await service.close();
  server.close();
  server.closeAllConnections();
};
process.once("SIGINT", close);
process.once("SIGTERM", close);
server.listen(Number(process.env.PORT?.trim() || 3001), "127.0.0.1", () =>
  console.log(`Chat server: http://127.0.0.1:${server.address().port}`),
);
```

Run `node getting-started/start.mjs` again, open the page and send `Hello`; the reply is now `You wrote: Hello`.
After restarting the example and reloading the page, you see an empty chat with your saved draft: the example keeps its messages only in memory.
Repeated testing can reach the example's [message and live-stream limits](browser-adapters.md#example-server-limits).
Your function can also return an async iterable of text pieces; the supplied `echo` function in `server.mjs` does that.
For an external reply service, use the callback's second argument, `{ signal }`, to cancel work when the server closes.

## Before production

- **Sign-in.** Replace the demonstration account with your authenticated identity and check conversation ownership on the server; see [example server limits](browser-adapters.md#example-server-limits).
- **Storage.** Use stable server and account identities as in the page; follow the [scope rules](browser-adapters.md#storage).
- **Sign-out.** Follow the coordinated [sign-out order](browser-adapters.md#storage) before changing credentials.
- **Messages and receipts.** Store both durably, including replay outcomes; see [server persistence](browser-adapters.md#example-server-limits) and [client message ids](reply-protocol.md#client-message-ids).
- **Hosts and origins.** Configure the exact accepted authorities and origins; see [server guards](browser-adapters.md#example-server-limits).
- **Several processes.** Share authoritative state and deduplication across them; see [server persistence](browser-adapters.md#example-server-limits).

## Next

Read [Using the package](../README.md#using-the-package) for the injected ports, [Extending waypoint](../README.md#extending-waypoint) for extension points, or [A UI of your own](../README.md#a-ui-of-your-own) for hooks.
The [browser adapters](browser-adapters.md), [reply protocol](reply-protocol.md), [message versions](message-versions.md), [form fill](form-fill-protocol.md) and [plan protocol](plan-protocol.md) describe the contracts.
Use [Verification](../README.md#verification) when checking your own server.
