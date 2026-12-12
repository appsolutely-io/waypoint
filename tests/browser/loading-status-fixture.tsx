import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  loadingParts,
  loadingRegions,
  observeLoading,
  waitingFixture,
} from "../support/loading-parts";
import "../../src/react/styles.css";

const params = new URLSearchParams(location.search);
const part =
  loadingParts.find((value) => value === params.get("part")) ?? "outline";
const h = await waitingFixture(part, params.has("several") ? 3 : 1);
const audit = observeLoading(loadingRegions[part]);
declare global {
  interface Window {
    waitingAudit: typeof audit;
  }
}
window.waitingAudit = audit;
function Fixture() {
  const [client, replace] = useState(h.first);
  const [shown, show] = useState(true);
  return (
    <>
      <button onClick={() => replace(h.next)}>Replace client</button>
      <button onClick={() => show(!shown)}>Toggle part</button>
      <button>Keep focus</button>
      {shown && <h.Part client={client} />}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
