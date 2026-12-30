export type ProblemMessageKey =
  | "chat.problem.signIn"
  | "chat.problem.retryable"
  | "chat.problem.rateLimited"
  | "chat.problem.refused"
  | "chat.problem.closed"
  | "chat.problem.full"
  | "chat.problem.declined"
  | "chat.problem.unavailable"
  | "chat.problem.storageConcurrency"
  | "chat.problem.stepUp"
  | "chat.problem.invalid"
  | "chat.problem.mismatch"
  | "chat.problem.agreement"
  | "chat.problem.attachmentsLost"
  | "chat.problem.inDoubt"
  | "chat.problem.replaced"
  | "chat.problem.needsAttention"
  | "chat.problem.stepUncertain"
  | "chat.problem.answered"
  | "chat.reply.stopRefused"
  | "chat.problem.details"
  | "chat.problem.code"
  | "chat.problem.reference"
  | "chat.problem.refresh";
export type ProblemCatalogue = Readonly<Record<ProblemMessageKey, string>>;
type ProblemSentences = Omit<ProblemCatalogue, "chat.problem.refresh">;
export const problemEnglish: ProblemSentences = {
  "chat.problem.signIn": "Sign in again to continue.",
  "chat.problem.retryable": "Something went wrong for a moment. Try again.",
  "chat.problem.rateLimited":
    "There are too many requests right now. Wait a moment, then try again.",
  "chat.problem.refused": "The site refused this request.",
  "chat.problem.closed": "This conversation is closed.",
  "chat.problem.full":
    "There is no room for more right now. Free some space, then try again.",
  "chat.problem.declined": "This plan was declined.",
  "chat.problem.unavailable": "The site is unavailable right now. Try again.",
  "chat.problem.storageConcurrency":
    "Concurrent writers are not safely supported by this storage. Use one writer, or provide atomic storage.",
  "chat.problem.stepUp": "Verification was cancelled.",
  "chat.problem.invalid":
    "This plan can't be used as it is. Ask for a new plan.",
  "chat.problem.mismatch":
    "Something changed since this plan was made. Review the current values.",
  "chat.problem.agreement":
    "The connection could not be renewed. Retry to check the current status.",
  "chat.problem.attachmentsLost":
    "Files not kept. Withdraw, then pick them again.",
  "chat.problem.inDoubt":
    "We couldn't confirm what happened. Check the current status before trying again.",
  "chat.problem.replaced": "A newer version replaced this. Refresh to see it.",
  "chat.problem.needsAttention":
    "This plan needs your attention. Review its status.",
  "chat.problem.stepUncertain":
    "A step request for a plan failed, and this window stopped that run. The step may have taken effect, even if the plan shows it as failed or shows no result.",
  "chat.problem.answered": "This question was already answered.",
  "chat.reply.stopRefused":
    "The reply you just asked to stop could not be stopped.",
  "chat.problem.details": "Details",
  "chat.problem.code": "Error code: {code}",
  "chat.problem.reference": "Reference: {id}",
};
export const problemSimplifiedChinese: ProblemSentences = {
  "chat.problem.signIn": "请重新登录后继续。",
  "chat.problem.retryable": "刚才出了点问题，请重试。",
  "chat.problem.rateLimited": "当前请求过多。请稍等片刻再重试。",
  "chat.problem.refused": "网站拒绝了此请求。",
  "chat.problem.closed": "此对话已关闭。",
  "chat.problem.full": "目前已达上限。请先释放一些空间，再重试。",
  "chat.problem.declined": "此计划已被拒绝。",
  "chat.problem.unavailable": "网站暂时无法使用，请重试。",
  "chat.problem.storageConcurrency":
    "当前存储无法安全支持并发写入。请仅使用一个写入端，或提供原子存储。",
  "chat.problem.stepUp": "验证已取消。",
  "chat.problem.invalid": "此计划无法按原样使用。请提出新的计划。",
  "chat.problem.mismatch": "自计划生成以来，相关内容已有变化。请查看当前的值。",
  "chat.problem.agreement": "未能更新连接。请重试以检查当前状态。",
  "chat.problem.attachmentsLost": "这些文件未被保留。请撤回消息后重新选择。",
  "chat.problem.inDoubt": "无法确认刚才的结果。请先查看当前状态，再重试。",
  "chat.problem.replaced": "已有更新的版本。请刷新查看。",
  "chat.problem.needsAttention": "此计划需要您处理。请查看它的状态。",
  "chat.problem.stepUncertain":
    "某项计划的一个步骤请求失败，此窗口已停止那次执行。即使计划显示该步骤失败或没有显示结果，该步骤仍可能已生效。",
  "chat.problem.answered": "此问题已被回答。",
  "chat.reply.stopRefused": "未能停止您刚才请求停止的回复。",
  "chat.problem.details": "详情",
  "chat.problem.code": "错误代码：{code}",
  "chat.problem.reference": "参考编号：{id}",
};
