/**
 * DSH event fold and reminder message construction.
 *
 * Host-agnostic rules live in reporter-core.mjs (a generated copy of
 * shared/reporter-core.mjs). This module re-exports them to keep the DSH
 * plugin's public surface unchanged.
 */

import {
  buildReminderText,
  countAssistantReply,
  createReporterState,
  isReminderDue,
  markReminderSent,
} from './reporter-core.mjs'

export {
  DEFAULT_INTERVAL,
  MIN_INTERVAL,
  buildReminderText,
  createReporterState,
  isReminderDue,
  normalizeInterval,
} from './reporter-core.mjs'

/** Message source kind used for the plugin's own visible notice. */
export const REMINDER_SOURCE_KIND = 'reporter-reminder'

/** Host-only Session projection key. */
export const REMINDER_STATE_KEY = 'reporterReminder'

/** Projection schema version; bump when the folded fields change meaning. */
export const REMINDER_STATE_VERSION = 2

/**
 * @typedef {import('./reporter-core.mjs').ReporterState} ReporterState
 */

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
 * @param {{ sinceTime?: number }} [options] Ignore events older than the upgrade baseline.
 * @returns {ReporterState}
 */
export function applyReporterEvent(state, event, { sinceTime = 0 } = {}) {
  if (typeof event?.time === 'number' && event.time < sinceTime) return state
  if (event?.type === 'assistant/message') {
    return countAssistantReply(state)
  }
  if (event?.type === 'user/message') {
    const message = event.data
    if (isReminderMessage(message)) {
      return markReminderSent(state)
    }
    if (isRealUserMessage(message)) {
      if (state.round === 0 && state.lastRemindedRound === 0) return state
      return createReporterState()
    }
  }
  return state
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
      summary: `汇报提醒：已完成 ${round} 轮思考，请先做检查点`,
    },
  }
}
