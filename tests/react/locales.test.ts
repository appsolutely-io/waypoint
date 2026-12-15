import { it, expect } from "vitest";
import {
  createFormatter,
  addMessages,
  english,
  simplifiedChinese,
} from "../../src/react/i18n";
import en from "../../src/messages/en";
import zhHans from "../../src/messages/zh-Hans";
import { scopeProblemMessages } from "../../src/react/format-snapshot";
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
it("the Sent mark on a sent message is in every catalogue", () => {
  for (const catalogue of [english, en])
    expect(catalogue["chat.pendingSent"]).toBe("Sent");
  for (const catalogue of [simplifiedChinese, zhHans])
    expect(catalogue["chat.pendingSent"]).toBe("已发送");
  expect(createFormatter("zh-Hans")("chat.pendingSent")).toBe("已发送");
  expect(createFormatter("en")("chat.pendingSent")).toBe("Sent");
});
for (const [locale, catalogue] of [
  ["en", en],
  ["zh-CN", zhHans],
] as const) {
  it(`${locale}: nested formatter calls restore the enclosing snapshot before cached lookup`, () => {
    addMessages(en, zhHans);
    const format = createFormatter(locale);
    const key = "chat.problem.retryable";
    const ready = scopeProblemMessages(format, true);
    const cold = scopeProblemMessages((key, values) => {
      expect(ready(key, values)).toBe(catalogue[key]);
      return format(key, values);
    }, false);
    expect(cold(key)).toBe("");
    expect(format(key)).toBe(catalogue[key]);
  });
  it(`${locale}: a throwing host formatter restores the package snapshot`, () => {
    addMessages(en, zhHans);
    const error = new Error("Host formatting failed");
    const cold = scopeProblemMessages(() => {
      throw error;
    }, false);
    expect(() => cold("chat.problem.retryable")).toThrow(error);
    expect(createFormatter(locale)("chat.problem.retryable")).toBe(
      catalogue["chat.problem.retryable"],
    );
  });
}
