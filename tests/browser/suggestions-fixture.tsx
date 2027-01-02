import { createRoot } from "react-dom/client";
import { createWaypointClient } from "../../src/core/client";
import { WaypointChat } from "../../src/react/index";
import { defaults, type PartProps } from "../../src/react/ui";
import { antdSkin } from "../../src/skin-antd/index";
import { createTestPlatform } from "../../src/testing/transport";
import "../../src/react/styles.css";

const params = new URLSearchParams(location.search);
const many = params.has("many");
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
    read: async (id) => ({
      protocol: "1.0",
      id,
      title: "Chat",
      messages: Array.from({ length: many ? 20 : 0 }, (_, i) => ({
        id: `message-${i}`,
        role: "assistant" as const,
        content: `Reply ${i}`,
        status: "completed" as const,
        createdAt: i,
        blocks: [],
      })),
    }),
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
      layout={params.get("layout") === "floating" ? "floating" : "panel"}
      suggestions={
        many
          ? Array.from({ length: 24 }, (_, i) => `Suggestion ${i}`)
          : ["Suggested"]
      }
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
