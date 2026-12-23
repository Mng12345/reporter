/**
 * Host-agnostic reporter reminder rules and copy.
 *
 * Canonical source: shared/reporter-core.mjs
 * Generated copies: dsh-plugin/reporter-core.mjs and zcode-plugin/lib/reporter-core.mjs
 * Keep copies byte-identical; run `npm run sync:shared`.
 */

/** Default reminder interval, in tool-using assistant replies. */
export const DEFAULT_INTERVAL = 5

/**
 * @typedef {{ round: number, lastRemindedRound: number }} ReporterState
 */

/** @returns {ReporterState} */
export function createReporterState() {
  return { round: 0, lastRemindedRound: 0 }
}

/**
 * Count one assistant message that contains at least one tool call.
 * @param {ReporterState} state
 * @returns {ReporterState}
 */
export function countToolRound(state) {
  return { ...state, round: state.round + 1, lastRemindedRound: state.lastRemindedRound }
}

/**
 * Record that the notice for the current round reached the model.
 * @param {ReporterState} state
 * @returns {ReporterState}
 */
export function markReminderSent(state) {
  if (state.lastRemindedRound === state.round) return state
  return { ...state, lastRemindedRound: state.round }
}

/**
 * Coerce a config value to a usable interval. Invalid values fall back to 5.
 * @param {unknown} value
 */
export function normalizeInterval(value) {
  return Number.isInteger(value) && value >= 1 ? value : DEFAULT_INTERVAL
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
    `汇报提醒：自最近一条用户消息以来，已完成 ${round} 轮含工具调用的回复。`,
    '请先回查用户原始要求和已核实的进展，然后在下一条回复开头写出三行检查点：',
    '累计进展：已完成什么、依据是什么、还差什么',
    '判断：对照用户要求，有无遗漏、偏差或未核实项',
    '下一步：紧接着做什么、要验证什么',
    '写完照常继续，不需要等待用户确认。',
  ].join('\n')
}
