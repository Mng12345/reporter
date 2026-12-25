/**
 * Reporter reminder rules and copy shared by the DSH host adapter.
 *
 * Canonical source: shared/reporter-core.mjs
 * Generated copy: dsh-plugin/reporter-core.mjs
 * Keep copies byte-identical; run `npm run sync:shared`.
 */

/** Default reminder interval, in persisted assistant replies. */
export const DEFAULT_INTERVAL = 5

/** A reminder reply is itself a persisted reply, so interval 1 would self-trigger. */
export const MIN_INTERVAL = 2

/**
 * @typedef {{ round: number, lastRemindedRound: number }} ReporterState
 */

/** @returns {ReporterState} */
export function createReporterState() {
  return { round: 0, lastRemindedRound: 0 }
}

/**
 * Count one persisted assistant reply, whether or not it used tools.
 * @param {ReporterState} state
 * @returns {ReporterState}
 */
export function countAssistantReply(state) {
  return { ...state, round: state.round + 1, lastRemindedRound: state.lastRemindedRound }
}

/**
 * Record that the notice for the current round reached the conversation.
 * @param {ReporterState} state
 * @returns {ReporterState}
 */
export function markReminderSent(state) {
  if (state.lastRemindedRound === state.round) return state
  return { ...state, lastRemindedRound: state.round }
}

/**
 * Coerce a config value to a usable interval. Values below 2 are invalid and
 * fall back to 5, including the legacy interval 1.
 * @param {unknown} value
 */
export function normalizeInterval(value) {
  return Number.isInteger(value) && value >= MIN_INTERVAL ? value : DEFAULT_INTERVAL
}

/**
 * Due means "at least interval rounds have accumulated since the last notice".
 * @param {ReporterState} state
 * @param {unknown} interval
 */
export function isReminderDue(state, interval) {
  return state.round > 0
    && state.round - state.lastRemindedRound >= normalizeInterval(interval)
}

/** Visible text of the notice injected for one checkpoint. @param {number} round */
export function buildReminderText(round) {
  return [
    `汇报提醒：自最近一条用户消息以来，已完成 ${round} 轮思考（每条助手回复计 1 轮，无论是否调用工具）。`,
    '请在下一条回复开头先写出三行检查点，再继续原来的任务：',
    '累计进展：已完成什么、依据是什么、还差什么',
    '判断：对照用户要求，有无遗漏、偏差或未核实项',
    '下一步：紧接着做什么、要验证什么',
    '写完照常继续，不需要等待用户确认。',
  ].join('\n')
}
