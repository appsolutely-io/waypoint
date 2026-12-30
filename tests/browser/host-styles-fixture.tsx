import { createRoot } from "react-dom/client";
import {
  Fragment,
  cloneElement,
  isValidElement,
  useContext,
  useState,
  type ReactNode,
  type CSSProperties,
} from "react";
import {
  Button,
  Checkbox,
  ConfigProvider,
  DatePicker,
  Drawer as HostDrawer,
  Form,
  Input,
} from "antd";
import dayjs from "dayjs";
import { semanticPopup } from "./antd-peer";
import { FormItemInputContext } from "antd/es/form/context";
import {
  createWaypointClient,
  type Conversation,
  type PlanRecord,
} from "../../src/index";
import samples from "../protocol/samples.json";
import {
  WaypointChat,
  ConfirmSheet,
  type WaypointChatProps,
  type PartProps,
  type ButtonProps,
} from "../../src/react/index";
import { defaults, partNames } from "../../src/react/ui";
import { createTestPlatform } from "../../src/testing/transport";
import { antdSkin, antdPrimitives } from "../../src/skin-antd/index";
import "../../src/react/styles.css";

const query = new URLSearchParams(location.search);
const layout = (query.get("layout") ?? "panel") as WaypointChatProps["layout"];
const skin = query.has("primitives")
  ? { primitives: antdPrimitives }
  : query.get("skin") === "antd"
    ? antdSkin
    : {};
const width = Number(query.get("width") ?? 768);
const content: Conversation = {
  protocol: "1.0",
  id: "style-fixture",
  title: "Conversation",
  messages: [
    {
      id: "message",
      role: "assistant",
      status: "completed",
      createdAt: 0,
      content:
        "Message 0\n\n> A quotation\n\n| Key | Value |\n| --- | --- |\n| A | B |\n\n- [ ] Task",
      blocks: [],
    },
  ],
};
if (query.has("attachments"))
  content.messages[0]!.attachments = [
    {
      id: "report",
      name: "quarterly-statements-and-supporting-documentation.pdf",
      mediaType: "application/pdf",
      size: 1_024,
    },
  ];
if (query.has("choice"))
  content.messages[0]!.blocks = [
    {
      id: "choice",
      type: "choice",
      fallback: "Choose an option",
      body: {
        options: ["First option", "Second option"],
        mode: query.get("choice") === "multiple" ? "multi" : "single",
      },
    },
  ];
const client = createWaypointClient({
  accountId: "style-fixture",
  conversationId: content.id,
  platform: createTestPlatform(),
  transport: {
    negotiate: async () => ({
      protocol: "1.0",
      capabilities: ["widgets", "plans"],
    }),
    read: async () => structuredClone(content),
    subscribe: () => () => {},
    send: async (reply) => ({ id: reply.clientReplyId }),
  },
});
await client.ready;
if (query.has("plan"))
  client.setPlan(structuredClone(samples.PlanRecord) as PlanRecord);
await client.setDraft("Keep this draft");
if (query.has("error")) client.report({ code: "retryable", id: "style-error" });
function DrawerLauncher() {
  const [open, setOpen] = useState(false);
  const Drawer = antdPrimitives.drawer;
  const Picker = antdPrimitives.datePicker!;
  return (
    <>
      <button data-host-canary="" onClick={() => setOpen(true)}>
        Open drawer
      </button>
      {open && query.has("directDrawer") ? (
        <Drawer
          open
          label="Direct drawer"
          closeLabel={query.get("closeLabel") ?? undefined}
          onClose={() => setOpen(false)}
        >
          <button>Host drawer action</button>
          <HostDrawer
            open
            getContainer={false}
            mask={false}
            title="Nested drawer"
          >
            Nested content
            {query.has("hostPicker") && <DatePicker aria-label="Nested date" />}
          </HostDrawer>
        </Drawer>
      ) : open && query.has("popup") ? (
        <Drawer open label="Style drawer" onClose={() => setOpen(false)}>
          <Picker label="Drawer date" value="" onChange={() => {}} />
          <DatePicker
            aria-label="Host drawer date"
            {...(semanticPopup
              ? { classNames: { popup: { root: "host-date-popup" } } }
              : { popupClassName: "host-date-popup" })}
            showTime
          />
        </Drawer>
      ) : (
        open && (
          <ConfirmSheet
            title="Style drawer"
            body="Drawer body"
            onProceed={() => setOpen(false)}
            onCancel={() => setOpen(false)}
          />
        )
      )}
    </>
  );
}
function Canary({ name }: { name: string }) {
  return (
    <section
      data-host-canary={name}
      style={{
        font: "14px monospace",
        color: "rgb(31, 47, 63)",
        textAlign: "start",
      }}
    >
      <button>Host button</button>
      <input aria-label={`Host ${name}`} />
      <textarea aria-label={`Host text ${name}`} />
      <select aria-label={`Host select ${name}`}>
        <option>Choice</option>
      </select>
      <a href="#host">Host link</a>
      <p>
        Host paragraph <code>host code</code>
      </p>
      <h1>Host heading</h1>
      <h2>Host subheading</h2>
      <h3>Host detail heading</h3>
      <blockquote>Host quotation</blockquote>
      <ol>
        <li>Host ordered item</li>
      </ol>
      <img
        alt="Host illustration"
        width={12}
        height={12}
        src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12'%3E%3Crect width='12' height='12' fill='gray'/%3E%3C/svg%3E"
      />
      <details>
        <summary>Host disclosure</summary>Text
      </details>
      <span role="alert" data-tone="danger">
        Host alert
      </span>
      <span role="status">Host status</span>
      <div role="group">
        <span role="status" />
      </div>
      <button role="tab" aria-selected="true">
        Host tab
      </button>
      <div role="tabpanel">
        <ul>
          <li>Host item</li>
        </ul>
      </div>
      <table>
        <tbody>
          <tr>
            <td>Host cell</td>
          </tr>
        </tbody>
      </table>
      <label>
        Host label
        <input type="checkbox" />
      </label>
      <Button>Host antd button</Button>
    </section>
  );
}
function HostPickerFeedback({ children }: { children: ReactNode }): ReactNode {
  const context = useContext(FormItemInputContext);
  const framing = context.feedbackIcon;
  if (!isValidElement<{ children?: ReactNode }>(framing))
    throw new Error("Expected Form.Item feedback framing");
  // The input context exposes custom feedback even in the minimum antd version.
  return (
    <FormItemInputContext.Provider
      value={{
        ...context,
        feedbackIcon: cloneElement(
          framing,
          {},
          <span data-form-feedback="" className="waypoint ant-picker-input">
            Host feedback
            <button className="ant-picker-suffix">Host feedback action</button>
          </span>,
        ),
      }}
    >
      {children}
    </FormItemInputContext.Provider>
  );
}
function StructureGallery(): ReactNode {
  const B = antdPrimitives.button;
  const C = antdPrimitives.checkbox!;
  const variants: ReactNode[] = [
    "Send",
    12,
    [
      <i key="icon" data-host-canary="icon">
        Icon
      </i>,
      "Send",
    ],
    ["Send", 12],
    undefined,
  ];
  return (
    <section data-structures="" data-wp-owned="">
      {variants.map((children, index) => (
        <div key={index} data-variant={index} data-wp-owned="">
          <div data-structure="baseline" data-wp-owned="">
            <Button style={{ "--wp-btn": 32 } as CSSProperties}>
              {children}
            </Button>
          </div>
          <div data-structure="adapter" data-wp-owned="">
            <B>{children}</B>
          </div>
        </div>
      ))}
      <div
        data-checkbox-baseline=""
        style={{ display: "flex", flexDirection: "column" }}
        data-wp-owned=""
      >
        <Checkbox>Accept terms</Checkbox>
      </div>
      <div
        data-checkbox-adapter=""
        style={{ display: "flex", flexDirection: "column" }}
        data-wp-owned=""
      >
        <C label="Accept terms" checked={false} onChange={() => {}} />
      </div>
    </section>
  );
}
function ReplacementButton({ onPress, ...props }: ButtonProps): ReactNode {
  return <button {...props} onClick={onPress} data-host-canary="replacement" />;
}
const clearable = query.has("clear");
const clearOptions =
  query.get("clear") === "custom"
    ? { allowClear: { clearIcon: <span data-clear-icon="">Clear</span> } }
    : { allowClear: true };

function ControlGallery(): ReactNode {
  const primitives = query.get("skin") === "antd" ? antdPrimitives : defaults;
  const B = primitives.button!;
  const T = primitives.textarea!;
  const I = primitives.input!;
  const C = primitives.checkbox!;
  const D = primitives.datePicker!;
  const InputFeedback =
    query.get("inputFeedback") === "stock" ? Fragment : HostPickerFeedback;
  return (
    <section data-wp-owned="" data-library-controls="">
      <B id="gallery-button">Available action</B>
      <button data-wp-owned="" id="gallery-primary" type="submit">
        Save
      </button>
      <a data-wp-owned="" id="gallery-link" href="#host">
        Gallery link
      </a>
      <select data-wp-owned="" id="gallery-select" aria-label="Gallery select">
        <option data-wp-owned="">Choice</option>
      </select>
      <B id="gallery-unavailable" aria-disabled>
        Unavailable action
      </B>
      {clearable && (
        <div data-host-canary="fields">
          <Input defaultValue="Value" />
          <DatePicker defaultValue={dayjs()} />
          <Input.TextArea defaultValue="Draft" />
        </div>
      )}
      <T label="Gallery text" value="Draft" onChange={() => {}} />
      {query.has("inputFeedback") ? (
        <Form>
          <Form.Item hasFeedback validateStatus="error">
            <InputFeedback>
              <I label="Gallery input" value="Value" onChange={() => {}} />
            </InputFeedback>
          </Form.Item>
        </Form>
      ) : (
        <I
          label="Gallery input"
          value="Value"
          invalid={query.has("inputError") || undefined}
          onChange={() => {}}
        />
      )}
      <C label="Gallery checkbox" checked={false} onChange={() => {}} />
      {query.has("feedback") ? (
        <Form
          prefixCls={
            query.get("feedback") === "custom" ? "host-form" : undefined
          }
        >
          <Form.Item hasFeedback validateStatus="error">
            <HostPickerFeedback>
              <D label="Gallery date" value="" onChange={() => {}} />
            </HostPickerFeedback>
          </Form.Item>
        </Form>
      ) : (
        <D
          label="Gallery date"
          value={clearable ? "2024-05-14T15:30:00Z" : ""}
          onChange={() => {}}
        />
      )}
      <DrawerLauncher />
    </section>
  );
}

const realCanaries = Object.fromEntries(
  partNames.map((name) => [
    name,
    ({ children }: PartProps) => (
      <>
        {children}
        <Canary name={`real-${name}`} />
      </>
    ),
  ]),
);
const controlSize = query.get("controlSize");
createRoot(document.getElementById("root")!).render(
  <ConfigProvider
    prefixCls={query.get("prefix") ?? undefined}
    componentSize={
      controlSize === "small" || controlSize === "large"
        ? controlSize
        : undefined
    }
    {...(clearable
      ? { input: clearOptions as object, textArea: clearOptions }
      : {})}
    componentDisabled={query.has("disabledControls") || undefined}
  >
    <div id="host" style={{ inlineSize: width }}>
      <WaypointChat
        client={client}
        {...skin}
        layout={layout}
        {...(query.has("replacement")
          ? { primitives: { ...antdPrimitives, button: ReplacementButton } }
          : {})}
        colorScheme={query.has("dark") ? "dark" : "light"}
        dir={query.has("rtl") ? "rtl" : "ltr"}
        conversations={
          query.has("rail")
            ? [{ id: "other", title: "Another conversation" }]
            : []
        }
        slots={{
          ...(query.has("canaries") ? realCanaries : {}),
          ...(query.has("drawer")
            ? { stepUpPrompt: () => <DrawerLauncher /> }
            : {}),
          ...(query.has("controls")
            ? { stepUpPrompt: () => <ControlGallery /> }
            : {}),
          ...(query.has("structures")
            ? { stepUpPrompt: () => <StructureGallery /> }
            : {}),
        }}
      />
    </div>
  </ConfigProvider>,
);
