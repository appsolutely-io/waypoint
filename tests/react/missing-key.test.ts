import { afterEach, expect, it, vi } from "vitest";
import {
  addMessages,
  createFormatter as webFormatter,
} from "../../src/react/i18n";
import { createFormatter as standaloneFormatter } from "../../src/messages/index";
import { recoveryEnglish } from "../../src/react/recovery-messages";
import { confirmationEnglish } from "../../src/react/confirmation-messages";
import { blockEnglish } from "../../src/react/block-messages";
import { problemEnglish } from "../../src/react/problem-messages";
import { replyEnglish } from "../../src/react/reply-messages";
import { formEnglish } from "../../src/react/form-messages";
import { composerEnglish } from "../../src/react/composer-messages";
import en from "../../src/messages/en";

type Format = (key: string, values?: Record<string, unknown>) => string;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function warnings() {
  return vi.spyOn(console, "warn").mockImplementation(() => {});
}

it("a key of a catalogue still loading is not reported, and shows once it joins", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  // A fresh module: the problem catalogue has not joined yet. It joins when
  // its chunk loads; until then its keys are not missing, only not here yet.
  vi.resetModules();
  const fresh = await import("../../src/react/i18n");
  const t = fresh.createFormatter("en") as Format;
  expect(t("chat.problem.refresh")).toBe("");
  expect(warn).not.toHaveBeenCalled();
  fresh.addMessages(problemEnglish, {});
  expect(t("chat.problem.refresh")).toBe(
    problemEnglish["chat.problem.refresh"],
  );
  expect(warn).not.toHaveBeenCalled();
});

it("once a key's catalogue has loaded, a key it lacks is reported and shown as the key", () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  addMessages(problemEnglish, {});
  const t = webFormatter("en") as Format;
  expect(t("chat.problem.notThere")).toBe("chat.problem.notThere");
  expect(warn).toHaveBeenCalledTimes(1);
  expect(String(warn.mock.calls[0]![0])).toContain('"chat.problem.notThere"');
  // A render loop does not repeat the report.
  t("chat.problem.notThere");
  expect(warn).toHaveBeenCalledTimes(1);
});

it("a key no catalogue could hold is missing at once", () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  const t = webFormatter("zh-CN") as Format;
  expect(t("chat.noSuchLabel")).toBe("chat.noSuchLabel");
  expect(warn).toHaveBeenCalledTimes(1);
});

it("in production a missing key is the key itself, without a report", () => {
  vi.stubEnv("NODE_ENV", "production");
  const warn = warnings();
  expect((webFormatter("en") as Format)("chat.quietlyMissing")).toBe(
    "chat.quietlyMissing",
  );
  expect((standaloneFormatter("en", {}) as Format)("chat.quietlyMissing")).toBe(
    "chat.quietlyMissing",
  );
  expect(warn).not.toHaveBeenCalled();
});

it("both entries treat a confirmed missing key alike", () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  const web = webFormatter("en") as Format;
  const standalone = standaloneFormatter("en", en) as Format;
  const webLabel = web("chat.alsoMissing");
  const webReport = warn.mock.calls.map((call) => String(call[0]));
  warn.mockClear();
  const standaloneLabel = standalone("chat.alsoMissingHere");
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

it("every key of a lazily loaded catalogue counts as loading until that catalogue joins", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = warnings();
  // A fresh module: no lazy catalogue has joined yet.
  vi.resetModules();
  const fresh = await import("../../src/react/i18n");
  const t = fresh.createFormatter("en") as Format;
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
      if (!(key in fresh.english)) expect([key, t(key)]).toEqual([key, ""]);
  expect(warn).not.toHaveBeenCalled();
});
