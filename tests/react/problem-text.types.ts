import type { ComponentProps } from "react";
import type { WaypointClient } from "../../src/index";
import { WaypointProvider } from "../../src/react/index";

function problemTextPublicTypes(client: WaypointClient): void {
  const stock: ComponentProps<typeof WaypointProvider> = {
    client,
    problemText: () => undefined,
  };
  const selective: ComponentProps<typeof WaypointProvider> = {
    client,
    problemText: (problem) =>
      problem.id === "reply-stop-refused" ? undefined : { text: problem.code },
  };
  void stock;
  void selective;
}
void problemTextPublicTypes;
