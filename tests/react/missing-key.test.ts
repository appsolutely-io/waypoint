import { afterEach, expect, it, vi } from "vitest";
import {
  recoveryEnglish,
  recoverySimplifiedChinese,
} from "../../src/react/recovery-messages";
import { confirmationEnglish } from "../../src/react/confirmation-messages";
import { blockEnglish } from "../../src/react/block-messages";
import { problemEnglish } from "../../src/react/problem-messages";
import { replyEnglish } from "../../src/react/reply-messages";
import { formEnglish } from "../../src/react/form-messages";
import { composerEnglish } from "../../src/react/composer-messages";
import en from "../../src/messages/en";
import zhHans from "../../src/messages/zh-Hans";

type Format = (key: string, values?: Record<string, unknown>) => string;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// Both entries, imported fresh: no lazy catalogue has joined and nothing has
// been reported yet, whatever an earlier test did.
async function entries() {
  vi.resetModules();
  const web = await import("../../src/react/i18n");
  const standalone = await import("../../src/messages/index");
  return { web, standalone };
}

it.each([
  [
    "en",
    en,
    "The file picker could not be loaded.",
    "Stop and the other reply controls could not be loaded.",
  ],
  ["zh-Hans", zhHans, "无法加载文件选择器。", "无法加载“停止”等回复控件。"],
] as const)(
  "%s names missing controls before any lazy words load",
  async (locale, catalogue, picker, controls) => {
    const { web, standalone } = await entries();
    const eager = web.createFormatter(locale);
    const host = standalone.createFormatter(locale, catalogue);
    for (const [key, expected] of [
      ["chat.filePickerUnavailable", picker],
      ["chat.replyControlsUnavailable", controls],
    ] as const) {
      expect(eager(key)).toBe(expected);
      expect(host(key)).toBe(expected);
    }
  },
);

function warnings() {
  return vi.spyOn(console, "warn").mockImplementation(() => {});
}

it("a key of a catalogue still loading is not reported, and shows once it joins", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  const { web } = await entries();
  const t = web.createFormatter("en") as Format;
  // The problem catalogue joins when its chunk loads; until then its keys
  // are not missing, only not here yet.
  expect(t("chat.problem.refused")).toBe("");
  expect(warn).not.toHaveBeenCalled();
  web.addMessages(problemEnglish, {});
  expect(t("chat.problem.refused")).toBe(
    problemEnglish["chat.problem.refused"],
  );
  expect(warn).not.toHaveBeenCalled();
});

it("once a key's catalogue has loaded, a key it lacks is reported and shown as the key", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  const { web } = await entries();
  web.addMessages(problemEnglish, {});
  const t = web.createFormatter("en") as Format;
  expect(t("chat.problem.notThere")).toBe("chat.problem.notThere");
  expect(warn.mock.calls).toEqual([
    ['waypoint: the en catalogue has no "chat.problem.notThere"'],
  ]);
  // A render loop does not repeat the report.
  t("chat.problem.notThere");
  expect(warn).toHaveBeenCalledTimes(1);
});

it("a key no catalogue could hold is missing at once", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  const { web } = await entries();
  const t = web.createFormatter("zh-CN") as Format;
  expect(t("chat.noSuchLabel")).toBe("chat.noSuchLabel");
  expect(warn).toHaveBeenCalledTimes(1);
});

it("tags that choose the same catalogue report a missing key once, naming that catalogue", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  const { web } = await entries();
  for (const locale of ["zh-CN", "zh-Hans", "zh"])
    expect((web.createFormatter(locale) as Format)("chat.noSuchLabel")).toBe(
      "chat.noSuchLabel",
    );
  for (const locale of ["en", "en-GB", "fr"])
    (web.createFormatter(locale) as Format)("chat.noSuchLabel");
  expect(warn.mock.calls).toEqual([
    ['waypoint: the zh-Hans catalogue has no "chat.noSuchLabel"'],
    ['waypoint: the en catalogue has no "chat.noSuchLabel"'],
  ]);
});

it("in production a missing key is the key itself, without a report", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const warn = warnings();
  const { web, standalone } = await entries();
  expect((web.createFormatter("en") as Format)("chat.quietlyMissing")).toBe(
    "chat.quietlyMissing",
  );
  expect(
    (standalone.createFormatter("en", {}) as Format)("chat.quietlyMissing"),
  ).toBe("chat.quietlyMissing");
  expect(warn).not.toHaveBeenCalled();
});

it("both entries treat a confirmed missing key alike", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  const { web, standalone } = await entries();
  const webLabel = (web.createFormatter("en") as Format)("chat.alsoMissing");
  const webReport = warn.mock.calls.map((call) => String(call[0]));
  warn.mockClear();
  const standaloneLabel = (standalone.createFormatter("en", en) as Format)(
    "chat.alsoMissingHere",
  );
  const standaloneReport = warn.mock.calls.map((call) => String(call[0]));
  expect([webLabel, standaloneLabel]).toEqual([
    "chat.alsoMissing",
    "chat.alsoMissingHere",
  ]);
  expect(webReport).toEqual([
    'waypoint: the en catalogue has no "chat.alsoMissing"',
  ]);
  expect(standaloneReport).toEqual([
    'waypoint: the en catalogue has no "chat.alsoMissingHere"',
  ]);
});

it("the standalone formatter reports a gap under the locale it is given", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  const { web, standalone } = await entries();
  // Handed a catalogue object, the standalone formatter cannot tell which
  // shipped entry it is, so it names the gap after the locale passed; the
  // web formatter names the catalogue it chose.
  expect(
    (standalone.createFormatter("zh-CN", zhHans) as Format)("chat.namedGap"),
  ).toBe("chat.namedGap");
  expect((web.createFormatter("zh-CN") as Format)("chat.namedGap")).toBe(
    "chat.namedGap",
  );
  expect(warn.mock.calls).toEqual([
    ['waypoint: the zh-CN catalogue has no "chat.namedGap"'],
    ['waypoint: the zh-Hans catalogue has no "chat.namedGap"'],
  ]);
});

it("a key missing from the same catalogue in both entries is reported once", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  const { web, standalone } = await entries();
  expect((web.createFormatter("en") as Format)("chat.sharedGap")).toBe(
    "chat.sharedGap",
  );
  expect(
    (standalone.createFormatter("en", en) as Format)("chat.sharedGap"),
  ).toBe("chat.sharedGap");
  expect(warn.mock.calls).toEqual([
    ['waypoint: the en catalogue has no "chat.sharedGap"'],
  ]);
});

it("every key of a lazily loaded catalogue counts as loading until that catalogue joins", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  const { web } = await entries();
  const t = web.createFormatter("en") as Format;
  for (const catalogue of [
    recoveryEnglish,
    confirmationEnglish,
    blockEnglish,
    problemEnglish,
    replyEnglish,
    formEnglish,
    composerEnglish,
  ])
    for (const key of Object.keys(catalogue))
      if (!(key in web.english)) expect([key, t(key)]).toEqual([key, ""]);
  expect(warn).not.toHaveBeenCalled();
});

const DEPRECATED_KEYS = [
  "chat.recovery.undoSelected",
  "chat.recovery.continue",
  "chat.recovery.notAvailableYet",
] as const;

it("formatting a deprecated recovery key warns once per catalogue", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  const { web, standalone } = await entries();
  web.addMessages(recoveryEnglish, recoverySimplifiedChinese);
  const deprecated = (catalogue: string, key: string) => [
    `waypoint: the ${catalogue} catalogue's "${key}" is deprecated; the recovery panel no longer shows it`,
  ];
  const expected: string[][] = [];
  for (const key of DEPRECATED_KEYS) {
    const webEnglish = web.createFormatter("en") as Format;
    expect(webEnglish(key)).toBe(recoveryEnglish[key]);
    expect(webEnglish(key)).toBe(recoveryEnglish[key]);
    expected.push(deprecated("en", key));
    expect((web.createFormatter("zh-CN") as Format)(key)).toBe(
      recoverySimplifiedChinese[key],
    );
    expected.push(deprecated("zh-Hans", key));
    // Shared with the web formatter by catalogue name, as a missing key is.
    expect((standalone.createFormatter("en", en) as Format)(key)).toBe(en[key]);
    // The standalone formatter names the catalogue by the locale it is given.
    expect((standalone.createFormatter("zh-CN", zhHans) as Format)(key)).toBe(
      zhHans[key],
    );
    expected.push(deprecated("zh-CN", key));
  }
  expect(recoverySimplifiedChinese["chat.recovery.continue"]).toBe("继续");
  expect(warn.mock.calls).toEqual(expected);
  const { DEPRECATED_MESSAGE_KEYS } =
    await import("../../src/react/missing-message");
  expect([...DEPRECATED_MESSAGE_KEYS]).toEqual([...DEPRECATED_KEYS]);
});

it("deprecated keys format silently in production", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const warn = warnings();
  const { web, standalone } = await entries();
  web.addMessages(recoveryEnglish, recoverySimplifiedChinese);
  for (const key of DEPRECATED_KEYS) {
    expect((web.createFormatter("en") as Format)(key)).toBe(
      recoveryEnglish[key],
    );
    expect((web.createFormatter("zh-CN") as Format)(key)).toBe(
      recoverySimplifiedChinese[key],
    );
    expect((standalone.createFormatter("en", en) as Format)(key)).toBe(en[key]);
  }
  expect(warn).not.toHaveBeenCalled();
});
