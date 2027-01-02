import { IntlMessageFormat } from "intl-messageformat";
import { englishCloseLabel } from "./drawer-label";
import { intlLocale } from "./intl-locale";
import { deprecatedMessage, missingMessage } from "./missing-message";
import type { RecoveryCatalogue } from "./recovery-messages";
import type { BlockCatalogue } from "./block-messages";
import type { ConfirmationCatalogue } from "./confirmation-messages";
import {
  problemEnglish,
  problemSimplifiedChinese,
  type ProblemCatalogue,
} from "./problem-messages";
import type { ReplyCatalogue } from "./reply-messages";
import type { FormCatalogue } from "./form-messages";
import type { ComposerCatalogue } from "./composer-messages";
export const english = {
  "form.valid": "Valid",
  "form.invalid": "Invalid",
  "form.title": "Fill this form",
  "form.closeHint":
    "Closing discards this fill; the reply stays in the conversation.",
  "form.generate": "Generate draft",
  "form.references": "Reference links",
  "form.attachment": "Private attachment",
  "form.regenerate": "Regenerate {field}",
  "form.replace": "Replace your edit?",
  "form.marker": "Form",
  "form.filter": "Filter by topic",
  "form.all": "All topics",
  "form.threads": "Sub-threads",
  "form.return": "Back to form or record",
  "form.unlinked": "Saved, not linked",
  "form.toolsLoading": "Draft tools are still loading.",
  "form.toolsFailed": "Draft tools couldn't load. Retry first.",
  "form.fixFirst": "Fix the highlighted fields first.",
  "form.number": "Enter a number.",
  "form.editInForm": "Edit this value in the form.",
  "form.imagesNow": "Images can't be attached right now.",
  "form.imagesHere": "Images can't be attached here.",

  "chat.title": "Conversation",
  "chat.empty": "Start a conversation",
  "chat.message": "Message",
  "chat.send": "Send",
  "chat.sending": "Sending",
  "chat.pendingSending": "Sending…",
  "chat.pendingUploading": "Uploading…",
  "chat.pendingSent": "Sent",
  "chat.attachmentFailed":
    "The site did not accept {names}. Withdraw, then pick another file.",
  "chat.attachmentLost": "Files not kept. Withdraw, then pick {names} again.",
  "chat.attachmentNotUploaded": "{names} not uploaded. Retry.",
  "chat.attachmentNotUploadedYet":
    "{names} not uploaded yet; wait, then retry.",
  "chat.formFilesRemoved":
    "This conversation takes a form; the files were removed.",
  "chat.pendingFailed": "Not sent",
  "chat.planUnavailable": "The plan's steps could not be loaded.",
  "chat.confirmationUnavailable": "The confirmation could not be loaded.",
  "chat.arrival": "New reply",
  "chat.arrivalExcerpt": "New reply: {excerpt}",
  "chat.arrivalFailed": "A reply could not be completed.",
  "chat.draftLeftBehind":
    "Conversation switched. Your earlier input stays in the previous conversation.",
  "chat.arrivalMany": "{count} new replies. Latest: {excerpt}",
  "chat.arrivalManyPlain": "{count} new replies",
  "chat.arrivalManyFailed":
    "{count} new replies; {failed} could not be completed.",
  "chat.arrivalAllFailed": "{count} replies could not be completed.",
  "chat.transcript": "Messages",
  "chat.outlineItem": "{role}, message {position}: {excerpt}",
  "chat.outlineItemPlain": "{role}, message {position}",
  "chat.roleUser": "You",
  "chat.roleAssistant": "Assistant",
  "chat.messageLoading": "Loading message…",
  "chat.messageUnavailable": "This message cannot be shown right now.",
  "chat.changesTo": "changes to",
  "chat.stepName": "Change {index}",
  "chat.stepNamed": "{name} {index}",
  "chat.fieldName": "Value {index}",
  "chat.scrollRegion": "Scrollable content",
  "chat.conversationReadFailed": "This conversation could not be loaded.",
  "chat.conversationsFailed": "Your conversations could not be loaded.",
  "chat.messagesUnavailable": "Some messages can't be formatted right now.",
  "chat.partUnavailable": "This part of the chat could not be loaded.",
  "chat.filePickerUnavailable": "The file picker could not be loaded.",
  "chat.replyControlsUnavailable":
    "Stop and the other reply controls could not be loaded.",
  "chat.reloadPage": "If it keeps failing, reload the page.",
  unsupportedContent:
    "Some content cannot be shown here. Contact the site administrator.",
  "chat.failure": "The request could not be completed.",
  "chat.update": "This chat needs an update.",
  "chat.conversationUnavailable":
    "This conversation is unavailable. Reload to continue; this does not stop a server turn.",
  "chat.reload": "Reload conversation",
  "chat.retry": "Retry",
  "chat.liveUpdatesStopped": "Live updates have stopped. Retry to reconnect.",
  "chat.problem.refresh": "Refresh",
  "chat.resend": "Resend",
  "chat.withdraw": "Withdraw",
  "chat.restored": "Restored text",
  "chat.restoredEdit": "Edit",
  "chat.restoredDiscard": "Discard",
  "chat.restoredFiles": "Pick {names} again.",
  "chat.restoredFilesUnavailable": "Files unavailable.",
  "chat.restoredFilesRequired":
    "Pick the files again, or discard the restored item to send the text without files.",
  "chat.dismiss": "Dismiss",
  "chat.historyOlder": "Load older messages",
  "chat.historyLoading": "Loading older messages…",
  "chat.historyFailed": "Earlier messages could not be loaded.",
  "chat.navigation.loading": "Loading message.",
  "chat.navigation.shown": "Message shown. Following new messages is paused.",
  "chat.navigation.unavailable": "Message could not be shown.",
  "chat.navigation.timeout": "Message navigation timed out.",
  "chat.latest": "Back to latest",
  // The key binding of Back to latest, shown beside it.
  "chat.latestShortcut": "{keys}",
  "chat.latestNew":
    "{count, plural, one {Back to latest, # new reply} other {Back to latest, # new replies}}",
  "chat.outline": "Message outline",
  "chat.outlineFilter": "Filter messages",
  "chat.outlineMatches":
    "{count, plural, =0 {No messages match} one {# message matches} other {# messages match}}",
  "chat.outlineSearching": "Searching…",
  "chat.rail": "Conversations",
  "chat.close": englishCloseLabel,
  "chat.quota": "Usage",
  "chat.actions": "Actions",
  "chat.panels": "Extra panels",
  "chat.submit": "Submit",
  "chat.confirm": "Confirm",
  "chat.cancel": "Cancel",
  "chat.stop": "Stop",
  "chat.planChanged": "The plan changed; confirm again.",
  "chat.planBusy":
    "Your confirmation was accepted, but this window was still finishing work on another plan, so it didn't start the plan you confirmed. Check that plan's current state.",
  "chat.planStoppedHere":
    "Your confirmation was sent. This window didn't run the plan this time because it had already stopped work on it. Check its current state or ask for a new plan.",
  "chat.stopped": "The plan was stopped. Start a new plan to continue.",
  "chat.scheduleUnavailable": "Scheduling is unavailable in this chat.",
  "chat.start": "Start time",
  "chat.end": "End time",
  "chat.view": "View change",
  "chat.irreversible": "Cannot be undone",
  "chat.stepUp":
    "{count, plural, one {# verification prompt} other {# verification prompts}}",
  "chat.stepUpLabel": "Verification code",
  "chat.plan": "Plan",
  "chat.favourite": "Favourite",
  "chat.run": "Run",
  "chat.flows": "Saved requests",
  "flow.favourites": "Favourites",
  "flow.most-used": "Most used",
  "flow.recent": "Recent",
  "flow.presets": "Presets",
  "reply.writing": "Writing",
  "reply.stopped": "Stopped",
  "reply.stopping": "Stopping…",
  "chat.sources": "Sources ({count})",
  "chat.source": "Source {index}: {title}",
  "reply.unavailable": "Reply unavailable",
  "reply.failed": "Reply failed",
  "reply.overdue": "This is taking longer than expected.",
  "reply.expected": "Waiting for a reply",
  "reply.expected-overdue":
    "Still waiting for a reply; this is taking longer than expected.",
  "reply.waiting": "Waiting for a reply",
  "reply.writingOverdue":
    "The reply is still being written and is taking longer than expected.",
  "reply.waitOverdue": "No reply yet; this is taking longer than expected.",
  "chat.roleNotice": "Notice",
  "chat.reply.recoveryGroup": "Reply recovery",
  "chat.reply.hostActivityGroup": "Host activity",
  "chat.loading": "Loading",
  "chat.before": "Before",
  "chat.after": "After",
  "chat.undo": "Undo",
  "chat.verify": "Verification required",
  "chat.startupLoading": "Loading this conversation…",
} as const;
// The recovery panel's messages live in its lazy chunk and join every
// formatter when that chunk loads.
export type MessageKey =
  | keyof typeof english
  | keyof RecoveryCatalogue
  | keyof ConfirmationCatalogue
  | keyof BlockCatalogue
  | keyof ProblemCatalogue
  | keyof ReplyCatalogue
  | keyof FormCatalogue
  | keyof ComposerCatalogue;
const added: { en: Record<string, string>; zh: Record<string, string> } = {
  en: { ...problemEnglish },
  zh: { ...problemSimplifiedChinese },
};
// The key namespaces of the catalogues that join with a lazy chunk. Until a
// catalogue of a namespace has joined, a key in it that is not found is
// still loading; once one has, or for a key outside them, it is missing.
const LAZY_NAMESPACES = [
  "chat.recovery.",
  "chat.confirmation.",
  "chat.block.",
  "chat.reply.",
  "chat.tool.",
  "chat.message.",
  "form.",
  "composer.",
];
const joined = new Set<string>();
export function addMessages(
  en: Record<string, string>,
  zh: Record<string, string>,
): void {
  Object.assign(added.en, en);
  Object.assign(added.zh, zh);
  for (const key of Object.keys(en))
    for (const namespace of LAZY_NAMESPACES)
      if (key.startsWith(namespace)) joined.add(namespace);
}
function stillLoading(key: string): boolean {
  return LAZY_NAMESPACES.some(
    (namespace) => key.startsWith(namespace) && !joined.has(namespace),
  );
}
export type MessageValues = Record<string, string | number | boolean>;
export type FormatMessage = (key: MessageKey, values?: MessageValues) => string;
export const simplifiedChinese: Record<keyof typeof english, string> = {
  "form.valid": "有效",
  "form.invalid": "无效",
  "form.title": "填写此表单",
  "form.closeHint": "关闭将丢弃本次填充；回复仍保留在对话中。",
  "form.generate": "生成草稿",
  "form.references": "参考链接",
  "form.attachment": "私有附件",
  "form.regenerate": "重新生成{field}",
  "form.replace": "替换你的修改吗？",
  "form.marker": "表单",
  "form.filter": "按主题筛选",
  "form.all": "所有主题",
  "form.threads": "子对话",
  "form.return": "返回表单或记录",
  "form.unlinked": "已保存，未关联",
  "form.toolsLoading": "草稿工具仍在加载。",
  "form.toolsFailed": "草稿工具无法加载，请先重试。",
  "form.fixFirst": "请先修正标出的字段。",
  "form.number": "请输入数字。",
  "form.editInForm": "请在表单中编辑此值。",
  "form.imagesNow": "现在无法附加图片。",
  "form.imagesHere": "此处无法附加图片。",

  "chat.title": "对话",
  "chat.empty": "开始对话",
  "chat.message": "消息",
  "chat.send": "发送",
  "chat.sending": "正在发送",
  "chat.pendingSending": "正在发送……",
  "chat.pendingUploading": "正在上传……",
  "chat.pendingSent": "已发送",
  "chat.attachmentFailed": "本站未接受 {names}。请撤回后另选文件。",
  "chat.attachmentLost": "这些文件未被保留。请撤回消息后重新选择 {names}。",
  "chat.attachmentNotUploaded": "{names} 未上传，请重试。",
  "chat.attachmentNotUploadedYet": "{names} 尚未上传；请稍等再重试。",
  "chat.formFilesRemoved": "此对话以表单进行，已移除文件。",
  "chat.pendingFailed": "未发送",
  "chat.planUnavailable": "无法加载此计划的步骤。",
  "chat.confirmationUnavailable": "无法加载确认内容。",
  "chat.arrival": "收到新回复",
  "chat.arrivalExcerpt": "收到新回复：{excerpt}",
  "chat.arrivalFailed": "有一条回复未能完成。",
  "chat.draftLeftBehind": "已切换对话，之前的输入留在原对话里。",
  "chat.arrivalMany": "收到 {count} 条新回复。最新一条：{excerpt}",
  "chat.arrivalManyPlain": "收到 {count} 条新回复",
  "chat.arrivalManyFailed": "收到 {count} 条新回复，其中 {failed} 条未能完成。",
  "chat.arrivalAllFailed": "{count} 条回复未能完成。",
  "chat.transcript": "消息",
  "chat.outlineItem": "{role}，第 {position} 条：{excerpt}",
  "chat.outlineItemPlain": "{role}，第 {position} 条",
  "chat.roleUser": "你",
  "chat.roleAssistant": "助手",
  "chat.messageLoading": "正在加载消息……",
  "chat.messageUnavailable": "暂时无法显示此消息。",
  "chat.changesTo": "改为",
  "chat.stepName": "更改 {index}",
  "chat.stepNamed": "{name} {index}",
  "chat.fieldName": "值 {index}",
  "chat.scrollRegion": "可滚动内容",
  "chat.conversationReadFailed": "无法加载此对话。",
  "chat.conversationsFailed": "无法加载你的对话列表。",
  "chat.messagesUnavailable": "部分消息暂时无法排版显示。",
  "chat.partUnavailable": "无法加载对话的这一部分。",
  "chat.filePickerUnavailable": "无法加载文件选择器。",
  "chat.replyControlsUnavailable": "无法加载“停止”等回复控件。",
  "chat.reloadPage": "如果一直失败，请重新加载页面。",
  unsupportedContent: "此处无法显示部分内容。请联系站点管理员。",
  "chat.failure": "无法完成请求。",
  "chat.update": "此对话需要更新后才能继续使用。",
  "chat.conversationUnavailable":
    "此对话暂时无法使用。请重新加载后继续；重新加载不会停止服务器正在处理的回复。",
  "chat.reload": "重新加载对话",
  "chat.retry": "重试",
  "chat.liveUpdatesStopped": "实时更新已停止。请重试以重新连接。",
  "chat.problem.refresh": "刷新",
  "chat.resend": "重新发送",
  "chat.withdraw": "撤回",
  "chat.restored": "恢复的内容",
  "chat.restoredEdit": "编辑",
  "chat.restoredDiscard": "丢弃",
  "chat.restoredFiles": "请重新选择 {names}。",
  "chat.restoredFilesUnavailable": "附件无法使用。",
  "chat.restoredFilesRequired":
    "请重新选择附件，或丢弃这段恢复的内容后仅发送文字。",
  "chat.dismiss": "关闭",
  "chat.historyOlder": "加载更早的消息",
  "chat.historyLoading": "正在加载更早的消息…",
  "chat.historyFailed": "未能加载更早的消息。",
  "chat.navigation.loading": "正在加载消息。",
  "chat.navigation.shown": "消息已显示。已暂停跟随新消息。",
  "chat.navigation.unavailable": "无法显示消息。",
  "chat.navigation.timeout": "消息导航超时。",
  "chat.latest": "回到最新消息",
  "chat.latestShortcut": "{keys}",
  "chat.latestNew": "{count, plural, other {回到最新消息，# 条新回复}}",
  "chat.outline": "消息大纲",
  "chat.outlineFilter": "筛选消息",
  "chat.outlineMatches":
    "{count, plural, =0 {没有匹配的消息} other {# 条消息匹配}}",
  "chat.outlineSearching": "正在搜索…",
  "chat.rail": "对话列表",
  "chat.close": "关闭",
  "chat.quota": "使用量",
  "chat.actions": "操作",
  "chat.panels": "附加面板",
  "chat.submit": "提交",
  "chat.confirm": "确认",
  "chat.cancel": "取消",
  "chat.stop": "停止",
  "chat.planChanged": "计划已更改，请重新确认。",
  "chat.planBusy":
    "确认已被接受，但当时此窗口还有另一项计划的工作尚未处理完，因此没有开始执行你确认的计划。请查看该计划目前的状态。",
  "chat.planStoppedHere":
    "确认已发送。此窗口此前已停止处理你确认的计划，因此这次没有执行该计划。请查看计划的当前状态，或请求新计划。",
  "chat.stopped": "计划已停止。请创建新计划以继续。",
  "chat.scheduleUnavailable": "此聊天不支持排期。",
  "chat.start": "开始时间",
  "chat.end": "结束时间",
  "chat.view": "查看修改",
  "chat.irreversible": "无法撤销",
  "chat.stepUp": "{count, plural, other {# 次验证}}",
  "chat.stepUpLabel": "验证码",
  "chat.plan": "计划",
  "chat.favourite": "收藏",
  "chat.run": "运行",
  "chat.flows": "已保存的请求",
  "flow.favourites": "收藏",
  "flow.most-used": "最常用",
  "flow.recent": "最近",
  "flow.presets": "预设",
  "reply.writing": "正在回复",
  "reply.stopped": "已停止",
  "reply.stopping": "正在停止…",
  "chat.sources": "来源（{count}）",
  "chat.source": "来源 {index}：{title}",
  "reply.unavailable": "无法回复",
  "reply.failed": "回复失败",
  "reply.overdue": "等待时间比预期更长。",
  "reply.expected": "等待回复",
  "reply.expected-overdue": "仍在等待回复，等待时间比预期更长。",
  "reply.waiting": "等待回复",
  "reply.writingOverdue": "仍在回复，等待时间比预期更长。",
  "reply.waitOverdue": "尚未收到回复，等待时间比预期更长。",
  "chat.roleNotice": "通知",
  "chat.reply.recoveryGroup": "回复恢复操作",
  "chat.reply.hostActivityGroup": "后台活动",
  "chat.loading": "加载中",
  "chat.before": "修改前",
  "chat.after": "修改后",
  "chat.undo": "撤销",
  "chat.verify": "需要验证",
  "chat.startupLoading": "正在加载此对话…",
};
// Regions where Chinese is written in Traditional characters: there is no
// catalogue for them, so they fall back to English.
const TRADITIONAL = /^(tw|hk|mo)$/;
// Mandarin, written in Simplified characters when no script or a
// Traditional region says otherwise: `zh` (the macrolanguage, Mandarin by
// default) and `cmn`.
const MANDARIN = /^(zh|cmn)$/;
// RFC 5646 section 2.1, the langtag production: language (with up to three
// extended language subtags), script, region, variants, extensions and
// private use. A private-use-only or irregular grandfathered tag does not
// fit it and falls back like any tag that is not well formed, which is
// also what it would get: none names a catalogue.
const LANGTAG =
  /^([a-z]{2,3}(-[a-z]{3}){0,3}|[a-z]{4,8})(-[a-z]{4})?(-([a-z]{2}|\d{3}))?(-([a-z\d]{5,8}|\d[a-z\d]{3}))*(-[\da-wyz](-[a-z\d]{2,8})+)*(-x(-[a-z\d]{1,8})+)?$/;
// The regular grandfathered tags that fit the langtag shape but name a
// Chinese language other than Mandarin (zh-guoyu is Mandarin).
const NOT_MANDARIN = /^zh-(hakka|min|xiang)\b/;
/**
 * The catalogue a BCP 47 tag gets. A tag that is not well formed under the
 * RFC 5646 grammar gets English, and so do the grandfathered Chinese tags
 * of languages other than Mandarin. Otherwise the language is the extended
 * language subtag when there is one, else the primary one; the script is
 * read right after the language and the region right after that, never
 * from extensions or private use. Mandarin with the Hans script, or with no
 * script and a region that is not Traditional, gets Simplified Chinese;
 * every other script and language gets English. `lang` is the tag itself
 * when its catalogue matches it, `en` otherwise.
 */
export function catalogueFor(locale = "en"): {
  catalogue: "en" | "zh";
  lang: string;
} {
  const fallback = { catalogue: "en", lang: "en" } as const;
  const tag = locale.toLowerCase();
  if (!LANGTAG.test(tag) || NOT_MANDARIN.test(tag)) return fallback;
  const subtags = tag.split("-");
  let language = subtags[0]!;
  let at = 1;
  // The grammar admits a three-letter subtag here only as an extended
  // language subtag, which names the language, and a two-letter one right
  // after the language only as the region. A missing subtag tests as
  // "undefined", which no pattern matches.
  while (/^[a-z]{3}$/.test(subtags[at]!)) language = subtags[at++]!;
  if (MANDARIN.test(language)) {
    const next = subtags[at]!;
    // A script decides; without one, the region after the language does.
    const simplified = /^[a-z]{4}$/.test(next)
      ? next === "hans"
      : !TRADITIONAL.test(next);
    return simplified ? { catalogue: "zh", lang: locale } : fallback;
  }
  return language === "en" ? { catalogue: "en", lang: locale } : fallback;
}
export function createFormatter(locale = "en"): FormatMessage {
  const chosen = catalogueFor(locale);
  const simplified = chosen.catalogue === "zh";
  const catalogue: Record<string, string> = simplified
    ? simplifiedChinese
    : english;
  const extra = simplified ? added.zh : added.en;
  // Plural and number rules follow the language of the text shown.
  const formatLocale = intlLocale(chosen.lang, simplified);
  const cache = new Map<MessageKey, IntlMessageFormat>();
  return (key, values) => {
    let formatter = cache.get(key);
    if (!formatter) {
      const message = catalogue[key] ?? extra[key];
      if (message === undefined) {
        // A key of a chunk that has not loaded yet renders as nothing until
        // it does; any other is missing, and shows as the key.
        if (stillLoading(key)) return "";
        // Reported by the catalogue shown, named as its own entry is, so
        // every tag that picks that catalogue reports a gap once.
        return missingMessage(simplified ? "zh-Hans" : "en", key);
      }
      deprecatedMessage(simplified ? "zh-Hans" : "en", key);
      formatter = new IntlMessageFormat(message, formatLocale);
      cache.set(key, formatter);
    }
    return String(formatter.format(values));
  };
}
