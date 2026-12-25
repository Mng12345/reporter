/**
 * Host half of the Reporter reminder bundle.
 *
 * Counts every committed assistant reply in each Session's projection and adds
 * a visible reminder at the next model step once the configured number of
 * rounds has elapsed. Main conversations, side conversations and subagents at
 * every depth are all eligible. It does not verify or force the checkpoint.
 */

import { randomUUID } from 'node:crypto'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import { defaultBaselineFile, loadOrCreateBaseline } from './baseline.js'
import {
  REMINDER_STATE_KEY,
  REMINDER_STATE_VERSION,
  applyReporterEvent,
  buildReminderMessage,
  createReporterState,
  isReminderDue,
  normalizeInterval,
  shouldInjectReminder,
} from './reporter-state.js'

export const name = 'reporter-reminder'

export const inject = ['sessionProjections']

/**
 * Loader-validated configuration. `volatile()` makes the interval editable
 * from the DSH settings page without remounting the plugin; `apply` reads the
 * live value at every step boundary.
 */
export const Config = z.object({
  interval: z.number()
    .step(1)
    .min(1)
    .default(5)
    .description('每隔几轮思考提醒一次（每条已落盘的助手回复计一轮；有效值至少为 2）')
    .volatile(),
})

const stateSchema = zod.object({
  round: zod.number().int().min(0),
  lastRemindedRound: zod.number().int().min(0),
})

/**
 * DSH wraps a volatile field in a live reference. Accept a plain value too so
 * direct callers and tests can use the same function.
 */
function readInterval(config) {
  let value = config?.interval
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    value = value.get()
  }
  if (value !== null && typeof value === 'object' && 'value' in value) {
    value = value.value
  }
  return normalizeInterval(value)
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ interval?: unknown }} config
 * @param {{ baselineFile?: string, baselineTime?: number }} [options]
 */
export function apply(ctx, config, options = {}) {
  const baselineTime = Number.isFinite(options.baselineTime)
    ? options.baselineTime
    : loadOrCreateBaseline(options.baselineFile ?? defaultBaselineFile(), ctx.logger)

  const registration = Promise.resolve(ctx.sessionProjections.register({
    key: REMINDER_STATE_KEY,
    stateSchema,
    stateVersion: REMINDER_STATE_VERSION,
    init: () => createReporterState(),
    apply: (state, event) => applyReporterEvent(state, event, { sinceTime: baselineTime }),
  }))

  let handle
  let registrationError
  registration.then(
    (registered) => { handle = registered },
    (error) => {
      registrationError = error
      ctx.logger?.warn?.('reporter-reminder: session projection registration failed', error)
    },
  )

  /** @returns {Promise<import('./reporter-state.js').ReporterState | null>} */
  async function stateOf(agent) {
    if (registrationError !== undefined) return null
    try {
      const current = handle ?? await registration
      return current.stateOf(agent.session)
    } catch (error) {
      ctx.logger?.warn?.('reporter-reminder: reading the Session projection failed', error)
      return null
    }
  }

  const intervalNow = () => readInterval(config)
  const noticeFor = (state) => buildReminderMessage(state.round, randomUUID())

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    if (payload.signal?.aborted) return decision

    const state = await stateOf(payload.agent)
    if (state === null) return decision
    if (!shouldInjectReminder(state, intervalNow(), decision.messages)) return decision

    // Spread the decision so fields such as startsRequestSeries survive, and
    // put the notice after the claimed messages so it is the latest instruction.
    return { ...decision, messages: [...decision.messages, noticeFor(state)] }
  })

  ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
    if (signal?.aborted) return

    const state = await stateOf(agent)
    if (state === null || !isReminderDue(state, intervalNow())) return

    // Normally the next step's pre-step hook injects the notice. This covers
    // the case where a tool result ends the turn before another step is built:
    // steering keeps the turn open for one reminder step.
    agent.steer(noticeFor(state))
  })
}
