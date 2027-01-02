import { it, expect, vi } from "vitest";
import {
  createFormatter,
  english,
  simplifiedChinese,
} from "../../src/react/i18n";
import en from "../../src/messages/en";
import zhHans from "../../src/messages/zh-Hans";
import {
  problemEnglish,
  problemSimplifiedChinese,
} from "../../src/react/problem-messages";
it("Simplified Chinese tags select that catalogue; Traditional ones keep English", () => {
  for (const locale of ["zh", "zh-CN", "zh-Hans", "zh-SG"])
    expect(createFormatter(locale)("chat.message")).toBe("消息");
  for (const locale of ["zh-TW", "zh-HK", "zh-Hant", "zh-MO"]) {
    expect(createFormatter(locale)("chat.message")).toBe("Message");
    expect(createFormatter(locale)("chat.stepUp", { count: 1 })).toBe(
      createFormatter("en")("chat.stepUp", { count: 1 }),
    );
  }
});
it("the Back to latest shortcut hint is in every catalogue, as the keys alone", () => {
  for (const catalogue of [english, simplifiedChinese, en, zhHans])
    expect(catalogue["chat.latestShortcut"]).toBe("{keys}");
});
it("every core key has non-empty text in both shipped locale entries", () => {
  for (const key of Object.keys(english)) {
    for (const catalogue of [simplifiedChinese, en, zhHans])
      expect(catalogue[key as keyof typeof english], key).toEqual(
        expect.stringMatching(/\S/),
      );
  }
});
it("the draft switch notice is in every catalogue", () => {
  for (const catalogue of [english, en])
    expect(catalogue["chat.draftLeftBehind"]).toBe(
      "Conversation switched. Your earlier input stays in the previous conversation.",
    );
  for (const catalogue of [simplifiedChinese, zhHans])
    expect(catalogue["chat.draftLeftBehind"]).toBe(
      "已切换对话，之前的输入留在原对话里。",
    );
});
it("the reconnect notice is in every catalogue", () => {
  for (const catalogue of [english, en])
    expect(catalogue["chat.liveUpdatesStopped"]).toBe(
      "Live updates have stopped. Retry to reconnect.",
    );
  for (const catalogue of [simplifiedChinese, zhHans])
    expect(catalogue["chat.liveUpdatesStopped"]).toBe(
      "实时更新已停止。请重试以重新连接。",
    );
});
it("the Sent mark on a sent message is in every catalogue", () => {
  for (const catalogue of [english, en])
    expect(catalogue["chat.pendingSent"]).toBe("Sent");
  for (const catalogue of [simplifiedChinese, zhHans])
    expect(catalogue["chat.pendingSent"]).toBe("已发送");
  expect(createFormatter("zh-Hans")("chat.pendingSent")).toBe("已发送");
  expect(createFormatter("en")("chat.pendingSent")).toBe("Sent");
});
for (const [locale, catalogue, problems] of [
  ["en", en, problemEnglish],
  ["zh-CN", zhHans, problemSimplifiedChinese],
] as const)
  it(`${locale}: every problem key is available before any lazy catalogue joins`, async () => {
    vi.resetModules();
    const { createFormatter } = await import("../../src/react/i18n");
    const format = createFormatter(locale);
    for (const key of Object.keys(problems) as (keyof typeof problems)[]) {
      const values = { code: "retryable", id: "reference" };
      expect(format(key, values)).toBe(
        problems[key].replace("{code}", values.code).replace("{id}", values.id),
      );
    }
    expect(format("chat.problem.refresh")).toBe(
      catalogue["chat.problem.refresh"],
    );
  });
