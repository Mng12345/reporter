import { buildReminderText, countToolRound, isReminderDue, markReminderSent } from './reporter-core.mjs'
import { withReporterState } from './state-store.mjs'
import { findToolMessageKey } from './transcript.mjs'

const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure'])

function nonEmptyString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value
  }
  return undefined
}

export function normalizeHookInput(payload) {
  if (payload === null || typeof payload !== 'object') return {}
  return {
    event: nonEmptyString(payload.hook_event_name, payload.hookEventName),
    sessionId: nonEmptyString(payload.session_id, payload.sessionId),
    transcriptPath: nonEmptyString(payload.transcript_path, payload.transcriptPath),
    toolUseId: nonEmptyString(payload.tool_use_id, payload.toolUseId),
  }
}

function toolReminderOutput(event, round) {
  return {
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext: buildReminderText(round),
    },
  }
}

function stopReminderOutput(round) {
  return {
    decision: 'block',
    reason: buildReminderText(round),
  }
}

/**
 * Apply one ZCode hook event. Returns the protocol object to print on stdout
 * (or null) plus an optional diagnostic for stderr. Throws only for an invalid
 * call setup; the CLI entrypoint turns every failure into fail-open exit 0.
 */
export function handleHookEvent(rawPayload, options) {
  const { dataDir, interval } = options ?? {}
  if (typeof dataDir !== 'string' || dataDir.length === 0) {
    throw new TypeError('handleHookEvent requires a dataDir')
  }
  const input = normalizeHookInput(rawPayload)
  if (!input.event || !input.sessionId) return { output: null }

  if (input.event === 'UserPromptSubmit') {
    const outcome = withReporterState(dataDir, input.sessionId, (state) => ({
      state: {
        ...state,
        round: 0,
        lastRemindedRound: 0,
        lastCountedMessageKey: null,
      },
    }))
    return { output: null, warning: outcome.warning }
  }

  if (TOOL_EVENTS.has(input.event)) {
    if (!input.toolUseId || !input.transcriptPath) {
      return { output: null, warning: 'tool hook input has no transcript_path or tool_use_id' }
    }
    const outcome = withReporterState(dataDir, input.sessionId, (state) => {
      const messageKey = findToolMessageKey(input.transcriptPath, input.toolUseId)
      if (messageKey === null) {
        return {
          state,
          warning: 'could not resolve the assistant message for this tool call from transcript',
        }
      }
      let next = state
      if (state.lastCountedMessageKey !== messageKey) {
        next = { ...countToolRound(state), lastCountedMessageKey: messageKey }
      }
      if (!isReminderDue(next, interval)) return { state: next }
      const round = next.round
      next = markReminderSent(next)
      return { state: next, output: toolReminderOutput(input.event, round) }
    })
    return { output: outcome.output ?? null, warning: outcome.warning }
  }

  if (input.event === 'Stop') {
    const outcome = withReporterState(dataDir, input.sessionId, (state) => {
      if (!isReminderDue(state, interval)) return { state }
      const round = state.round
      return { state: markReminderSent(state), output: stopReminderOutput(round) }
    })
    return { output: outcome.output ?? null, warning: outcome.warning }
  }

  return { output: null }
}
