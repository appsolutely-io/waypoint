export type BuiltinFlowTab = "favourites" | "most-used" | "recent" | "presets";
export type FlowTab = BuiltinFlowTab | { id: string; labelKey: string };
export const DEFAULT_FLOW_TABS: readonly BuiltinFlowTab[] = Object.freeze([
  "favourites",
  "most-used",
  "recent",
  "presets",
]);
export function flowTabId(tab: FlowTab): string {
  return typeof tab === "string" ? tab : tab.id;
}
