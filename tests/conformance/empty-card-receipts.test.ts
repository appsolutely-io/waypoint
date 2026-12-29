import { createServer, request as sendHttp } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import { runConformance } from "../../src/conformance/index";
import { sameOriginRequest } from "../../src/conformance/http";

for (const adapter of ["default", "custom"] as const)
  for (const empty of ["both", "first", "replay"] as const)
    it(`reports ${empty} empty card receipts using the ${adapter} adapter`, async () => {
      const host = await createFixtureServer({ testMode: true });
      let receipts = 0;
      const shouldEmpty = (
        body: string | undefined,
        status: number,
      ): boolean => {
        const sent = body
          ? (JSON.parse(body) as { clientReplyId?: string })
          : undefined;
        if (
          !sent?.clientReplyId?.startsWith("card-answer-a-") ||
          status < 200 ||
          status >= 300
        )
          return false;
        receipts++;
        return (
          empty === "both" ||
          (empty === "first" ? receipts === 1 : receipts === 2)
        );
      };
      const proxy = createServer((incoming, outgoing) => {
        let body = "";
        incoming.on("data", (chunk: Buffer) => {
          body += chunk.toString();
        });
        incoming.on("end", () => {
          const upstream = sendHttp(
            new URL(incoming.url!, host.url),
            { method: incoming.method, headers: incoming.headers },
            (answer) => {
              const status = answer.statusCode!;
              if (shouldEmpty(body, status)) {
                answer.resume();
                outgoing.writeHead(status);
                outgoing.end();
              } else {
                outgoing.writeHead(status, answer.headers);
                answer.pipe(outgoing);
              }
            },
          );
          upstream.on("error", () => {
            outgoing.writeHead(502);
            outgoing.end();
          });
          outgoing.on("close", () => upstream.destroy());
          upstream.end(body);
        });
      });
      try {
        const request = sameOriginRequest(host.url);
        if (adapter === "default")
          await new Promise<void>((resolve) =>
            proxy.listen(0, "127.0.0.1", resolve),
          );
        const baseUrl =
          adapter === "default"
            ? `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
            : host.url;
        const result = await runConformance({
          baseUrl,
          ...(adapter === "custom"
            ? {
                request: async (
                  ...args: Parameters<typeof request>
                ): ReturnType<typeof request> => {
                  const answer = await request(...args);
                  return shouldEmpty(args[1]?.body, answer.status)
                    ? { status: answer.status, body: null }
                    : answer;
                },
              }
            : { request: sameOriginRequest(baseUrl) }),
          clientIdDeadlineMs: 80,
          clientIdPollMs: 2,
        });
        expect(receipts, result.failures.join("; ")).toBe(2);
        if (empty === "both") {
          expect(result.failures).toEqual([]);
          expect(
            result.skipped?.filter((name) => name === "one answer per card"),
          ).toHaveLength(1);
        } else {
          expect(result.failures).toContain("one answer per card");
          expect(result.skipped).not.toContain("one answer per card");
        }
      } finally {
        if (proxy.listening) {
          proxy.closeAllConnections();
          await new Promise<void>((resolve) => proxy.close(() => resolve()));
        }
        await host.close();
      }
    }, 20000);
