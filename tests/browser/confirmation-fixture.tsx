import { createRoot } from "react-dom/client";
import { createWaypointClient } from "../../src/core/client";
import { WaypointChat } from "../../src/react/index";
import { config } from "../support/client";
import {
  presentationLabels,
  presentationRecord,
  valuedItems,
} from "../support/plan-presentation";
import "../../src/react/styles.css";

const params = new URLSearchParams(location.search);
const locale = params.get("locale") === "zh-Hans" ? "zh-Hans" : "en";
const chinese = locale === "zh-Hans";
const kind = params.get("items");
const record = presentationRecord(
  kind === "labels"
    ? [{ label: chinese ? "更新文档" : "Update documents" }]
    : kind === "mixed"
      ? [valuedItems[0]!, { label: chinese ? "更新摘要" : "Update summary" }]
      : valuedItems,
);
if (chinese) {
  record.confirmation!.heading = "请检查这些更新";
  record.confirmation!.actionLabel = "应用更新";
  record.confirmation!.undo = "可以恢复原来的内容。";
}
if (params.has("long")) {
  const before = "A".repeat(2048);
  const after = "ب".repeat(2048);
  record.confirmation!.items = [
    { label: "Long values", before, after },
    { label: "More changes" },
  ];
  if (record.plan.kind === "immediate") {
    record.plan.steps = [record.plan.steps[0]!];
    record.plan.steps[0]!.before = { "internal-field": before };
    record.plan.steps[0]!.after = { "internal-field": after };
  }
}
const comparison = params.get("comparison");
if (comparison && record.plan.kind === "immediate") {
  const pairs: Record<string, [string, string]> = {
    rtl: ["قديم", "جديد"],
    ltr: ["Old value", "New value"],
    mixed: ["قديم", "New value"],
  };
  const [before, after] = pairs[comparison]!;
  record.plan.steps = [record.plan.steps[0]!];
  record.plan.steps[0]!.before = { "internal-field": before };
  record.plan.steps[0]!.after = { "internal-field": after };
}
const scheme = params.get("scheme") === "dark" ? "dark" : "light";
const client = createWaypointClient(
  config({
    plans: {
      read: async () => structuredClone(record),
      request: async () => {},
      heartbeat: async () => {},
    },
  }),
);
await client.ready;
createRoot(document.getElementById("root")!).render(
  <WaypointChat
    client={client}
    locale={locale}
    dir={params.get("dir") === "rtl" ? "rtl" : "ltr"}
    colorScheme={scheme}
    planLabels={
      chinese
        ? { resource: () => "文档", field: () => "标题" }
        : presentationLabels
    }
  />,
);
await client.readPlan(record.id);
