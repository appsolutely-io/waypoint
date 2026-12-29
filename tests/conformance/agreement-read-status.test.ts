import { expect, it } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import { runConformance } from "../../src/conformance/index";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";

for (const target of ["binding", "answer"] as const)
  for (const status of [403, 404, 302, 503, 200])
    for (const keep of status === 503 || status === 200
      ? [false]
      : [false, true])
      it(`judges ${target} read ${status} with ${keep ? "retained" : "empty"} body`, async () => {
        const host = await createFixtureServer({ testMode: true });
        const real = sameOriginRequest(host.url);
        let negotiations = 0,
          agreement: string | undefined,
          hits = 0;
        try {
          const result = await runConformance({
            baseUrl: host.url,
            stream: sameOriginStream(host.url),
            clientIdDeadlineMs: 1000,
            clientIdPollMs: 2,
            request: async (path, init, options) => {
              if (path === "/negotiate") negotiations++;
              const answer = await real(path, init, options);
              if (
                path === "/negotiate" &&
                negotiations === (target === "binding" ? 2 : 3)
              )
                agreement = (answer.body as { agreementId?: string })
                  .agreementId;
              if (
                /^\/conversations\/[^/?]+$/.test(path) &&
                (init?.method ?? "GET") === "GET" &&
                negotiations === (target === "binding" ? 2 : 4) &&
                new Headers(init?.headers).get("Waypoint-Agreement") ===
                  agreement &&
                agreement !== undefined &&
                hits === 0
              ) {
                hits++;
                return { status, body: keep ? answer.body : null };
              }
              return answer;
            },
          });
          expect(hits).toBe(1);
          const name =
            target === "binding"
              ? "agreement binding"
              : "agreement keeps its answer";
          if (status === 200 || status === 503)
            expect(result.failures).not.toContain(name);
          else expect(result.failures).toContain(name);
        } finally {
          await host.close();
        }
      });
