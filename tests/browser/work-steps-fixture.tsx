import { createRoot } from "react-dom/client";
import {
  createWaypointClient,
  type TransportEvent,
} from "../../src/core/client";
import {
  createScriptedTransport,
  createTestPlatform,
} from "../../src/testing/transport";
import { WaypointChat } from "../../src/react/index";
import { antdSkin } from "../../src/skin-antd/index";
import type { ReplyStep } from "../../src/protocol/generated";
import "../../src/react/styles.css";

const params = new URLSearchParams(location.search);
const chinese = params.get("lang") === "zh-CN";
const label = params.has("long")
  ? "x".repeat(120)
  : chinese
    ? "查询库存"
    : "Checking stock";
const { transport } = createScriptedTransport();
let receive!: (event: TransportEvent) => void;
const client = createWaypointClient({
  accountId: "fixture",
  conversationId: "work",
  platform: createTestPlatform(),
  transport: {
    ...transport,
    negotiate: async () => ({ protocol: "1.2", capabilities: [] }),
    read: async () => ({
      protocol: "1.2",
      id: "work",
      title: "Work",
      messages: [
        {
          id: "user",
          role: "user",
          content: chinese ? "检查库存" : "Check stock",
          blocks: [],
          createdAt: 0,
        },
        {
          id: "reply",
          role: "assistant",
          content: "",
          status: "writing",
          blocks: [],
          createdAt: 1,
        },
      ],
    }),
    subscribe: (_id, listener) => {
      receive = listener;
      return () => {};
    },
  },
});
await client.ready;
let sequence = 0;
const step = (id: string, label: string, status: ReplyStep["status"]): void => {
  receive({
    type: "frame",
    frame: {
      protocol: "1.2",
      sequence: ++sequence,
      type: "step",
      messageId: "reply",
      step: { id, label, status },
    },
  });
};
createRoot(document.getElementById("root")!).render(
  <>
    <nav aria-label="Fixture controls">
      {(["running", "done", "failed"] as const).map((status) => (
        <button key={status} onClick={() => step("stock", label, status)}>
          {status}
        </button>
      ))}
      <button
        onClick={() =>
          step("orders", chinese ? "读取订单" : "Reading orders", "running")
        }
      >
        Add step
      </button>
    </nav>
    <WaypointChat
      client={client}
      {...(params.get("skin") === "antd" ? antdSkin : {})}
      locale={chinese ? "zh-CN" : "en"}
      layout="page"
      colorScheme={params.get("scheme") === "dark" ? "dark" : "light"}
    />
  </>,
);
