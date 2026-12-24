import { createRoot } from "react-dom/client";
import { createWaypointClient } from "../../src/core/client";
import { WaypointChat } from "../../src/react/index";
import { MessageVersionActions } from "../../docs/examples/message-versions";
import { config } from "../support/client";
import "../../src/react/styles.css";

let content = "Partial";
let index = 2;
const client = createWaypointClient({
  ...config(),
  versions: {
    edit: async () => {},
    regenerate: async () => {},
    select: async ({ index: chosen }) => {
      index = chosen;
      content = `Version ${chosen}`;
    },
  },
  transport: {
    ...config().transport,
    negotiate: async () => ({
      protocol: "1.0",
      capabilities: ["reply-stop"],
      agreementId: "binding",
    }),
    read: async (id) => ({
      protocol: "1.0",
      id,
      title: "Chat",
      messages: [
        {
          id: "reply",
          role: "assistant",
          content,
          blocks: [],
          createdAt: 0,
          status: "writing",
          versionIndex: index,
          versionCount: 3,
        },
      ],
    }),
  },
});
await client.ready;
createRoot(document.getElementById("root")!).render(
  <>
    <button onClick={() => void client.selectVersion("reply", 1)}>
      Read earlier
    </button>
    <button
      onClick={() => {
        content = "Changed 1";
        void client.refresh();
      }}
    >
      Read replacement
    </button>
    <WaypointChat
      client={client}
      parts={{
        messageActions: (props) => <MessageVersionActions {...props} />,
      }}
    />
  </>,
);
