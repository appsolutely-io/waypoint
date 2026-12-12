import { expect, it } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";

async function cardHost(fault?: "changed-422") {
  const host = await createFixtureServer({ testMode: true, fault });
  try {
    const session = (await fetch(host.url + "/__conformance/session", {
      method: "POST",
    }).then((response) => response.json())) as {
      session: string;
      csrf: string;
    };
    const headers = {
      "Content-Type": "application/json",
      Cookie: `waypoint=${session.session}`,
      "X-CSRF-Token": session.csrf,
    };
    const post = async (route: string, body: unknown) => {
      const response = await fetch(host.url + route, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      return {
        status: response.status,
        body: (await response.json()) as Record<string, unknown>,
      };
    };
    await post("/__conformance/script", {
      protocol: "1.0",
      turns: [
        {
          blocks: [
            {
              type: "form",
              id: "question",
              fallback: "Answer",
              body: {
                fields: [{ name: "note", label: "Note" }],
              },
            },
          ],
        },
      ],
    });
    const made = await post("/conversations", {
      protocol: "1.0",
      title: "Replay",
    });
    expect(made.status).toBe(201);
    const route = `/conversations/${made.body.id}`;
    expect(
      (
        await post(route + "/messages", {
          protocol: "1.0",
          clientMessageId: "question-user",
          content: "Choose",
        })
      ).status,
    ).toBe(200);
    return {
      close: host.close,
      answer: (body: object) => post(route + "/replies", body),
      read: async () =>
        fetch(host.url + route, { headers }).then((response) =>
          response.json(),
        ),
    };
  } catch (error) {
    await host.close();
    throw error;
  }
}

it.each([undefined, "changed-422"] as const)(
  "replays matching JSON content and refuses changed content (%s)",
  async (fault) => {
    const host = await cardHost(fault);
    try {
      const body = {
        protocol: "1.0",
        kind: "form",
        clientReplyId: "same-answer",
        blockId: "question",
        values: { note: "Ready", tags: ["a", "b"], point: { x: 1, y: 2 } },
      };
      const first = await host.answer(body);
      expect(first.status).toBe(200);
      expect(
        await host.answer({
          values: { point: { y: 2, x: 1 }, tags: ["a", "b"], note: "Ready" },
          blockId: "question",
          clientReplyId: "same-answer",
          kind: "form",
          protocol: "1.0",
        }),
      ).toEqual(first);
      for (const values of [
        { ...body.values, tags: ["b", "a"] },
        { ...body.values, point: { x: 1, y: 3 } },
        { ...body.values, extra: null },
      ]) {
        const changed = await host.answer({ ...body, values });
        expect(changed.status).toBe(fault ? 422 : 409);
        expect(changed.body.code).toBe(fault ? "invalid" : "refused");
      }
      const read = await host.read();
      expect(read.messages[1].blocks[0]).toMatchObject({
        answered: true,
        answer: {
          kind: "form",
          clientReplyId: "same-answer",
          blockId: "question",
        },
      });
    } finally {
      await host.close();
    }
  },
);

for (const kind of ["form", "message"] as const) {
  const body = {
    protocol: "1.0",
    kind,
    clientReplyId: "protocol-replay",
    ...(kind === "form"
      ? { blockId: "question", values: { note: "Ready" } }
      : { clientMessageId: "reply-user", content: "Ready" }),
    metadata: { protocol: "nested" },
  };
  it.each(["changed", "omitted"] as const)(
    `replays a ${kind} reply with %s top-level protocol`,
    async (protocol) => {
      const host = await cardHost();
      try {
        const first = await host.answer(body);
        expect(first.status).toBe(200);
        expect(
          await host.answer({
            ...body,
            protocol: protocol === "changed" ? "1.2" : undefined,
          }),
        ).toEqual(first);
      } finally {
        await host.close();
      }
    },
  );
  it(`refuses a ${kind} reply with changed nested protocol`, async () => {
    const host = await cardHost();
    try {
      expect((await host.answer(body)).status).toBe(200);
      const changed = await host.answer({
        ...body,
        metadata: { protocol: "different" },
      });
      expect(changed.status).toBe(409);
      expect(changed.body.code).toBe("refused");
      expect(await host.answer(body)).toMatchObject({ status: 200 });
    } finally {
      await host.close();
    }
  });
}

it("distinguishes a stored null from a missing answer key", async () => {
  const host = await cardHost();
  try {
    const body = {
      protocol: "1.0",
      kind: "form",
      clientReplyId: "null-answer",
      blockId: "question",
      values: { note: null },
    };
    const first = await host.answer(body);
    expect(first.status).toBe(200);
    expect(
      await host.answer({
        values: { note: null },
        blockId: "question",
        clientReplyId: "null-answer",
        kind: "form",
        protocol: "1.0",
      }),
    ).toEqual(first);
    expect((await host.answer({ ...body, values: {} })).status).toBe(409);
  } finally {
    await host.close();
  }
});

it("applies concurrent identical HTTP card answers only once", async () => {
  const host = await cardHost();
  try {
    const body = {
      protocol: "1.0",
      kind: "form",
      clientReplyId: "simultaneous",
      blockId: "question",
      values: { note: "Ready" },
    };
    const results = await Promise.all([host.answer(body), host.answer(body)]);
    expect(results[0]?.status).toBe(200);
    expect(results[1]).toEqual(results[0]);
    const read = await host.read();
    expect(read.messages).toHaveLength(2);
    expect(read.messages[1].blocks[0]).toMatchObject({
      answered: true,
      answer: { clientReplyId: "simultaneous" },
    });
  } finally {
    await host.close();
  }
});
