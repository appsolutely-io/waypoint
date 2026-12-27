import { createRoot } from "react-dom/client";
import { createWaypointClient } from "../../src/core/client";
import { WaypointChat } from "../../src/react/index";
import { defaults, type PartProps } from "../../src/react/ui";
import { antdSkin } from "../../src/skin-antd/index";
import { createTestPlatform } from "../../src/testing/transport";
import "../../src/react/styles.css";

const params = new URLSearchParams(location.search);
let sends = 0;
let accept!: () => void;
const checking = new Promise<void>((resolve) => {
  accept = resolve;
});
const client = createWaypointClient({
  accountId: "suggestions",
  conversationId: "conversation",
  platform: createTestPlatform(),
  ...(params.has("slow") ? { beforeSend: () => checking } : {}),
  transport: {
    negotiate: async () => ({ protocol: "1.0", capabilities: [] }),
    read: async (id) => ({ protocol: "1.0", id, title: "Chat", messages: [] }),
    send: async (input) => {
      sends++;
      return { id: input.clientReplyId };
    },
    subscribe: () => () => {},
  },
});
function UnfocusableComposer(props: PartProps) {
  return <defaults.textarea {...props} disabled />;
}
declare global {
  interface Window {
    suggestionFixture: {
      state(): { draft: string; sends: number };
      accept(): void;
    };
  }
}
window.suggestionFixture = {
  accept,
  state: () => ({ draft: client.getSnapshot().draft, sends }),
};
await client.ready;
const host = document.getElementById("root")!;
host.tabIndex = -1;
const mount = params.has("shadow") ? host.attachShadow({ mode: "open" }) : host;
createRoot(mount).render(
  <>
    <input aria-label="Outside" />
    <WaypointChat
      client={client}
      suggestions={["Suggested"]}
      {...(params.get("keys")
        ? { shortcuts: { send: params.get("keys")! } }
        : {})}
      {...(params.get("skin") === "antd" ? antdSkin : {})}
      primitives={{
        ...(params.get("skin") === "antd" ? antdSkin.primitives : {}),
        ...(params.has("unfocusable") ? { textarea: UnfocusableComposer } : {}),
      }}
    />
  </>,
);
