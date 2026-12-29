import { conversationPath, noteRefusedId } from "./conversation-path";
import type {
  HttpRequest,
  ConformanceResult,
  ConformanceAuthOptions,
} from "./index";
import { authenticateSession, authFailure } from "./auth";
import type { Conversation, BlockFormFill } from "../protocol/generated";
import { FORM_SCENARIOS } from "./scenarios";
import { isStoredMessage, messageReply } from "./message";
import {
  allUnchanged,
  readAvailable,
  refusalMessagesUnchanged,
  readResponse,
  skipOnce,
  sendAvailable,
  refusalUnchanged,
  refusalStatus,
  requestRefusal,
} from "./observe";
import { createConformanceRun, type ConformanceRun } from "./run-context";
export async function runFormFillConformance(
  rawRequest: HttpRequest,
  options?: ConformanceAuthOptions,
): Promise<ConformanceResult> {
  return runFormFillSuite(rawRequest, options, "1.1");
}
/**
 * The form-fill checks as a client that negotiated `protocol`, bound to
 * `agreementId` when the host issued one.
 */
export async function runFormFillSuite(
  rawRequest: HttpRequest,
  options: ConformanceAuthOptions | undefined,
  protocol: string,
  agreementId?: string,
  context: ConformanceRun = createConformanceRun(),
): Promise<ConformanceResult> {
  const failures = context.progress?.failures ?? [];
  const scenarios = context.progress?.scenarios ?? [];
  const skipped = context.progress?.skipped ?? [];
  const session = await authenticateSession(rawRequest, options);
  if (!session) return authFailure();
  const { request } = session;
  const headers =
    agreementId === undefined
      ? session.headers
      : { ...session.headers, "Waypoint-Agreement": agreementId };
  const once = (path: string, value: unknown) =>
    request(path, {
      method: "POST",
      headers,
      body: JSON.stringify({ protocol, ...(value as object) }),
    });
  const post = (path: string, value: unknown) =>
    path === "/conversations" &&
    !(value as { clientCreationId?: string }).clientCreationId
      ? once(path, value)
      : sendAvailable(() => once(path, value), context);
  const read = async (
    id: string,
    holds: (messages: Conversation["messages"]) => boolean = () => true,
  ) => {
    const result = await readResponse(
      () => request(conversationPath(id), { headers }),
      context,
      (body) => {
        const messages = (body as Conversation | null)?.messages;
        return Array.isArray(messages) && holds(messages);
      },
    );
    return result ?? { status: 0, body: null };
  };
  const check = async (name: string, run: () => Promise<boolean>) => {
    scenarios.push(name);
    try {
      if (!(await run())) failures.push(name);
    } catch (error) {
      failures.push(name);
      noteRefusedId(error, failures);
    }
  };
  const subject = {
    key: context.id("form-fixture-a"),
    resource: "items",
    label: "Item",
    route: "/items/new",
    state: "pending",
  };
  const create = {
    mode: "form-fill",
    title: "Form fixture",
    subject,
    clientCreationId: context.id("form-create-a"),
  };
  let root: Conversation;
  try {
    const created = await post("/conversations", create);
    root = created.body as Conversation;
    if (!root && (created.status < 200 || created.status >= 300))
      throw new Error("Conversation creation unavailable");
  } catch {
    return {
      passed: false,
      failures: ["form create"],
      scenarios: ["form create"],
      skipped: [],
    };
  }
  await check(
    FORM_SCENARIOS.replay,
    async () =>
      ((await post("/conversations", create)).body as Conversation).id ===
      root.id,
  );
  await check(FORM_SCENARIOS.refetch, async () => {
    const value = (await read(root.id)).body as Conversation;
    return value.mode === "form-fill" && value.subject?.key === subject.key;
  });
  await check(FORM_SCENARIOS.filtering, async () => {
    const second = await post("/conversations", {
      ...create,
      subject: { ...subject, key: context.id("form-fixture-b") },
      clientCreationId: context.id("form-create-b"),
    });
    if (!(second.status >= 200 && second.status < 300))
      skipOnce(skipped, FORM_SCENARIOS.filtering);
    const result = await readResponse(
      () => request(`/conversations?subject=${subject.key}`, { headers }),
      context,
      Array.isArray,
    );
    if (!result) return false;
    const items = result.body as Conversation[];
    return (
      result.status === 200 &&
      items.length === 1 &&
      items[0]!.id === root.id &&
      items.every((item) => item.subject?.key === subject.key)
    );
  });
  const fill = {
    kind: "form-fill",
    request: {
      text: "Draft",
      references: ["https://example.test/reference"],
      attachments: ["private-image"],
      fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
    },
  };
  const allowedFills = new Set<string>();
  const checkFill = async (id: string, scope: "root" | "child") => {
    const currentFill = {
      ...fill,
      clientReplyId: context.id(`form-fill-${scope}`),
      request: {
        ...fill.request,
        requestId: context.id(`form-request-${scope}`),
      },
    };
    allowedFills.add(currentFill.request.requestId);
    const first = await post(conversationPath(id, "replies"), currentFill);
    const second = await post(conversationPath(id, "replies"), currentFill);
    const value = (await read(id)).body as Conversation;
    const blocks = value.messages
      .flatMap((message) => message.blocks)
      .filter((block) => block.type === "form.fill") as BlockFormFill[];
    const block = blocks[0];
    return (
      first.status === 200 &&
      second.status === 200 &&
      typeof (first.body as { id?: unknown } | null)?.id === "string" &&
      (first.body as { id: string }).id ===
        (second.body as { id?: unknown } | null)?.id &&
      blocks.length === 1 &&
      block?.body.requestId === currentFill.request.requestId &&
      Object.keys(block.body.values).join() === "title" &&
      ["valid", "invalid"].includes(
        block.body.values.title!.validation.status,
      ) &&
      Array.isArray(block.body.values.title!.validation.messages)
    );
  };
  await check(FORM_SCENARIOS.validation, () => checkFill(root.id, "root"));
  const refuse = (path: string, body: unknown) =>
    requestRefusal(() => once(path, body), context);
  const absent = (
    contains: (message: Conversation["messages"][number]) => boolean,
  ) =>
    refusalMessagesUnchanged(
      () => request(conversationPath(root.id), { headers }),
      (messages) => !messages.some(contains),
      context,
    );
  await check(FORM_SCENARIOS.sensitive, async () => {
    const requestId = context.id("form-forbidden-request");
    const refused = await refuse(conversationPath(root.id, "replies"), {
      ...fill,
      clientReplyId: context.id("forbidden"),
      request: {
        ...fill.request,
        requestId,
        fields: [
          { name: "secret", tier: "sensitive", label: "Secret", value: "" },
        ],
      },
    });
    return (
      !!refused &&
      (await absent((message) =>
        message.blocks.some(
          (block) =>
            block.type === "form.fill" &&
            ((block as BlockFormFill).body.requestId === requestId ||
              !allowedFills.has((block as BlockFormFill).body.requestId)),
        ),
      ))
    );
  });
  let childId: string | undefined;
  await check(FORM_SCENARIOS.child, async () => {
    const child = (
      await post("/conversations", {
        ...create,
        clientCreationId: context.id("form-child-a"),
        parentConversationId: root.id,
        field: "title",
      })
    ).body as Conversation;
    if (typeof child.id === "string") childId = child.id;
    const listed = await readResponse(
      () => request(`/conversations?subject=${subject.key}`, { headers }),
      context,
      Array.isArray,
    );
    if (!listed || listed.status !== 200) return false;
    const items = listed.body as Conversation[];
    return (
      new Set(items.map((item) => item.id)).size === items.length &&
      items.every(
        (item) =>
          (item.id === root.id || item.id === child.id) &&
          item.subject?.key === subject.key,
      ) &&
      child.parentConversationId === root.id &&
      child.mode === "form-fill" &&
      child.subject?.key === subject.key &&
      (await checkFill(child.id, "child"))
    );
  });
  await check(FORM_SCENARIOS.wrongSubject, async () => {
    const otherSubject = context.id("another");
    const listedIds = async (
      allowed?: ReadonlySet<string>,
    ): Promise<Set<string> | false | undefined> => {
      const ids = new Set<string>();
      const clean = await allUnchanged(
        [subject.key, otherSubject].map((key) => async () => {
          const result = await request(
            `/conversations?subject=${encodeURIComponent(key)}`,
            { headers },
          );
          if (key === otherSubject && refusalStatus(result.status) === true)
            return true;
          if (result.status !== 200 || !Array.isArray(result.body))
            return undefined;
          for (const conversation of result.body as Conversation[]) {
            if (typeof conversation?.id !== "string") return false;
            if (allowed && !allowed.has(conversation.id)) return false;
            ids.add(conversation.id);
          }
          return true;
        }),
      );
      return clean === true ? ids : clean;
    };
    const before = await readAvailable(listedIds, context, undefined, true);
    if (!before) return false;
    before.add(root.id);
    if (childId !== undefined) before.add(childId);
    const refused = await refuse("/conversations", {
      ...create,
      clientCreationId: context.id("form-child-wrong"),
      parentConversationId: root.id,
      field: "title",
      subject: { ...subject, key: otherSubject },
    });
    return (
      !!refused &&
      (await refusalUnchanged(async () => {
        const after = await listedIds(before);
        return after === undefined ? undefined : after !== false;
      }, context))
    );
  });
  await check(FORM_SCENARIOS.general, async () => {
    const ordinary = await post("/conversations", {
      title: "Ordinary fixture",
    });
    if (ordinary.status < 200 || ordinary.status >= 300) return false;
    const reply = messageReply(protocol, {
      clientMessageId: context.id("general-message"),
      content: context.content("An ordinary message"),
    });
    const accepted = await post(
      conversationPath((ordinary.body as Conversation).id, "messages"),
      reply,
    );
    const copies = (messages: Conversation["messages"]) =>
      messages.filter((message) => isStoredMessage(message, reply)).length;
    const stored = (
      await read(
        (ordinary.body as Conversation).id,
        // A null message is an answer too: `copies` then fails the check.
        (messages) => messages.includes(null as never) || copies(messages) > 0,
      )
    ).body as Conversation;
    const forbidden = messageReply(protocol, {
      clientMessageId: context.id("form-general-message"),
      content: context.content("Forbidden general message"),
    });
    const refused = await refuse(
      conversationPath(root.id, "messages"),
      forbidden,
    );
    return (
      accepted.status >= 200 &&
      accepted.status < 300 &&
      copies(stored.messages) === 1 &&
      !!refused &&
      (await absent((message) => isStoredMessage(message, forbidden)))
    );
  });
  return { passed: failures.length === 0, failures, scenarios, skipped };
}
