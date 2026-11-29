import { it, expect } from "vitest";
import {
  createFormatter,
  english,
  simplifiedChinese,
} from "../../src/react/i18n";
import en from "../../src/messages/en";
import zhHans from "../../src/messages/zh-Hans";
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
