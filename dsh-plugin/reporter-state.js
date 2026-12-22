/**
 * Pure state fold and reminder rules for the reporter reminder plugin.
 *
 * This module deliberately imports no DSH runtime package so it can be tested
 * with plain Node. The state is derived only from committed Session events.
 */

/** Default reminder interval, in tool-using assistant replies. */
export const DEFAULT_INTERVAL = 5

/** Message source kind used for the plugin's own visible notice. */
export const REMINDER_SOURCE_KIND = 'reporter-reminder'

/** Host-only Session projection key. */
export const REMINDER_STATE_KEY = 'reporterReminder'

/** Projection schema version; bump when the folded fields change meaning. */
export const REMINDER_STATE_VERSION = 1

/**
 * @typedef {{ round: number, lastRemindedRound: number }} ReporterState
 * round counts tool-calling assistant messages since the latest real user message.
 * lastRemindedRound is the round value at which this plugin's notice was committed.
 */

/** @returns {ReporterState} */
export function createReporterState() {
  return { round: 0, lastRemindedRound: 0 }
}

/**
 * An assistant reply counts only when it contains at least one tool-call block.
 * @param {unknown} message
 */
export function hasToolCall(message) {
  return Array.isArray(message?.content)
    && message.content.some((block) => block?.type === 'tool-call')
}

/** @param {unknown} message */
export function isReminderMessage(message) {
  return message?.source?.kind === REMINDER_SOURCE_KIND
}

/**
 * Only a user-authored message resets the count. Plugin notices, tool results,
 * compaction checkpoints and synthetic user-role contexts all have other kinds.
 * @param {unknown} message
 */
export function isRealUserMessage(message) {
  return message?.role === 'user' && message?.source?.kind === 'user'
}

/**
 * Fold one committed Session event. Unrelated events return the same state
 * reference so projections publish nothing for them.
 * @param {ReporterState} state
 * @param {{ type?: string, data?: any }} event
 * @returns {ReporterState}
 */
export function applyReporterEvent(state, event) {
  if (event?.type === 'assistant/message') {
    if (!hasToolCall(event.data?.message)) return state
    return { round: state.round + 1, lastRemindedRound: state.lastRemindedRound }
  }
  if (event?.type === 'user/message') {
    const message = event.data
    if (isReminderMessage(message)) {
      if (state.lastRemindedRound === state.round) return state
      return { round: state.round, lastRemindedRound: state.round }
    }
    if (isRealUserMessage(message)) {
      if (state.round === 0 && state.lastRemindedRound === 0) return state
      return createReporterState()
    }
  }
  return state
}

/**
 * Coerce a config value to a usable interval. Invalid values fall back to 5;
 * the Host schema rejects them before they reach normal operation.
 * @param {unknown} value
 */
export function normalizeInterval(value) {
  return Number.isInteger(value) && value >= 1 ? value : DEFAULT_INTERVAL
}

/**
 * Due means "at least interval rounds have accumulated since the last notice".
 * This works for any configured interval, including one changed mid-session.
 * @param {ReporterState} state
 * @param {unknown} interval
 */
export function isReminderDue(state, interval) {
  return state.round > 0
    && state.round - state.lastRemindedRound >= normalizeInterval(interval)
}

/**
 * Decide whether the Host should add a notice to an entering step. If the
 * inbox already carries our notice (for example after a turn-stopping steer),
 * do not add a second one.
 * @param {ReporterState} state
 * @param {unknown} interval
 * @param {readonly unknown[] | undefined} messages
 */
export function shouldInjectReminder(state, interval, messages) {
  if (!isReminderDue(state, interval)) return false
  return !(Array.isArray(messages) && messages.some(isReminderMessage))
}

/** Visible text of the notice injected for one checkpoint. */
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

/**
 * Build the user-role message carried by the reminder. Its source kind is not
 * `user`, so the projection does not treat it as a real user message and never
 * resets the round count.
 * @param {number} round
 * @param {string} id
 */
export function buildReminderMessage(round, id) {
  return {
    id,
    role: 'user',
    content: [{ type: 'text', text: buildReminderText(round) }],
    source: {
      kind: REMINDER_SOURCE_KIND,
      form: 'notice',
      summary: `汇报提醒：已完成 ${round} 轮，请先做检查点`,
    },
  }
}
