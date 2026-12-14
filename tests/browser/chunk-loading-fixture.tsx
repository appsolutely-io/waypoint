import { useState } from "react";
import { createRoot } from "react-dom/client";
import { chunkParts, chunkFixture } from "../support/chunk-parts";
import "../../src/react/styles.css";

const params = new URLSearchParams(location.search);
const part =
  chunkParts.find((value) => value === params.get("part")) ?? "outline";
const h = await chunkFixture(part, params.has("several") ? 3 : 1);
function Fixture() {
  const [client, replace] = useState(h.first);
  const [shown, show] = useState(true);
  const [visibility, reveal] = useState(params.get("visibility") ?? "visible");
  return (
    <>
      <button onClick={() => replace(h.next)}>Replace client</button>
      <button onClick={() => show(!shown)}>Toggle part</button>
      <button onClick={() => reveal("visible")}>Reveal first</button>
      <button onClick={() => reveal("hidden")}>Hide first</button>
      <button onClick={() => reveal("inert")}>Make first inert</button>
      <button>Keep focus</button>
      <div
        data-waiter="first"
        hidden={visibility === "hidden"}
        inert={visibility === "inert"}
        aria-hidden={visibility === "aria-hidden" || undefined}
        style={
          visibility === "css-hidden"
            ? { display: "none" }
            : visibility === "css-invisible"
              ? { visibility: "hidden" }
              : undefined
        }
      >
        {shown &&
          (visibility === "dialog" ? (
            <dialog>
              <h.Part client={client} />
            </dialog>
          ) : visibility === "details" ? (
            <details>
              <summary>More information</summary>
              <h.Part client={client} />
            </details>
          ) : (
            <h.Part client={client} />
          ))}
      </div>
      {params.has("paired") && (
        <div data-waiter="second">
          <h.Part client={h.first} />
        </div>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
