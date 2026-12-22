import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_INTERVAL,
  REMINDER_SOURCE_KIND,
  applyReporterEvent,
  buildReminderMessage,
  buildReminderText,
  createReporterState,
  hasToolCall,
  isReminderDue,
  isReminderMessage,
  normalizeInterval,
  shouldInjectReminder,
} from '../reporter-state.js'

const assistant = (content) => ({
  type: 'assistant/message',
  data: { message: { role: 'assistant', content } },
})
const toolAssistant = () => assistant([{ type: 'tool-call', id: 't', name: 'x', arguments: '{}' }])
const textAssistant = () => assistant([{ type: 'text', text: 'done' }])
const user = (sourceKind = 'user') => ({
  type: 'user/message',
  data: { role: 'user', content: [], source: { kind: sourceKind } },
})
const reminder = () => ({
  type: 'user/message',
  data: { role: 'user', content: [], source: { kind: REMINDER_SOURCE_KIND } },
})

test('defaults and coercion', () => {
  assert.equal(DEFAULT_INTERVAL, 5)
  assert.equal(normalizeInterval(undefined), 5)
  assert.equal(normalizeInterval(0), 5)
  assert.equal(normalizeInterval(1.5), 5)
  assert.equal(normalizeInterval('3'), 5)
  assert.equal(normalizeInterval(1), 1)
  assert.equal(normalizeInterval(12), 12)
  assert.deepEqual(createReporterState(), { round: 0, lastRemindedRound: 0 })
})

test('only tool-call assistant messages increment, one per message', () => {
  const s0 = createReporterState()
  assert.equal(applyReporterEvent(s0, textAssistant()), s0)
  assert.equal(applyReporterEvent(s0, { type: 'tool/result', data: {} }), s0)

  const s1 = applyReporterEvent(s0, toolAssistant())
  assert.notEqual(s1, s0)
  assert.deepEqual(s1, { round: 1, lastRemindedRound: 0 })
  assert.deepEqual(s0, { round: 0, lastRemindedRound: 0 })

  const parallel = assistant([
    { type: 'tool-call', id: 'a', name: 'x', arguments: '{}' },
    { type: 'tool-call', id: 'b', name: 'y', arguments: '{}' },
    { type: 'text', text: 'before tools' },
  ])
  assert.deepEqual(applyReporterEvent(s1, parallel), { round: 2, lastRemindedRound: 0 })
  assert.equal(hasToolCall({ content: [{ type: 'text', text: 'hi' }] }), false)
  assert.equal(hasToolCall({}), false)
})

test('real user messages reset; plugin notices, checkpoints and other sources do not', () => {
  let state = { round: 3, lastRemindedRound: 0 }
  assert.equal(applyReporterEvent(state, user('compact-checkpoint')), state)
  assert.equal(applyReporterEvent(state, user('some-plugin')), state)
  assert.equal(applyReporterEvent(state, user('tool')), state)
  assert.equal(applyReporterEvent(state, { type: 'user/message', data: { role: 'user', content: [] } }), state)

  state = { round: 3, lastRemindedRound: 0 }
  assert.deepEqual(applyReporterEvent(state, user()), { round: 0, lastRemindedRound: 0 })
  const alreadyReset = createReporterState()
  assert.equal(applyReporterEvent(alreadyReset, user()), alreadyReset)
})

test('a committed notice records the round without changing the count', () => {
  assert.deepEqual(applyReporterEvent({ round: 5, lastRemindedRound: 0 }, reminder()), { round: 5, lastRemindedRound: 5 })
  const marked = { round: 5, lastRemindedRound: 5 }
  assert.equal(applyReporterEvent(marked, reminder()), marked)
  assert.equal(isReminderMessage({ source: { kind: 'user' } }), false)
  assert.equal(isReminderMessage({ source: { kind: REMINDER_SOURCE_KIND } }), true)
})

test('due is based on rounds since the last notice, for any interval', () => {
  assert.equal(isReminderDue({ round: 0, lastRemindedRound: 0 }, 5), false)
  assert.equal(isReminderDue({ round: 4, lastRemindedRound: 0 }, 5), false)
  assert.equal(isReminderDue({ round: 5, lastRemindedRound: 0 }, 5), true)
  assert.equal(isReminderDue({ round: 5, lastRemindedRound: 5 }, 5), false)
  assert.equal(isReminderDue({ round: 9, lastRemindedRound: 5 }, 5), false)
  assert.equal(isReminderDue({ round: 10, lastRemindedRound: 5 }, 5), true)
  assert.equal(isReminderDue({ round: 8, lastRemindedRound: 5 }, 3), true)
  assert.equal(isReminderDue({ round: 7, lastRemindedRound: 5 }, 3), false)
  assert.equal(isReminderDue({ round: 13, lastRemindedRound: 5 }, 8), true)
  assert.equal(isReminderDue({ round: 12, lastRemindedRound: 5 }, 8), false)
  assert.equal(isReminderDue({ round: 6, lastRemindedRound: 0 }, 3), true)
  assert.equal(isReminderDue({ round: 4, lastRemindedRound: 0 }, 3), true)
})

test('five-round cadence over a sequence of events', () => {
  let state = createReporterState()
  let reminders = 0
  for (let round = 1; round <= 12; round += 1) {
    state = applyReporterEvent(state, toolAssistant())
    if (shouldInjectReminder(state, 5, [])) {
      state = applyReporterEvent(state, reminder())
      reminders += 1
    }
  }
  assert.equal(reminders, 2)
  assert.deepEqual(state, { round: 12, lastRemindedRound: 10 })
})

test('no duplicate notice when the entering messages already contain one', () => {
  const due = { round: 5, lastRemindedRound: 0 }
  assert.equal(shouldInjectReminder(due, 5, []), true)
  assert.equal(shouldInjectReminder(due, 5, undefined), true)
  assert.equal(shouldInjectReminder(due, 5, [{ role: 'user', content: [], source: { kind: 'other' } }]), true)
  assert.equal(shouldInjectReminder(due, 5, [reminder().data]), false)
  assert.equal(shouldInjectReminder({ round: 4, lastRemindedRound: 0 }, 5, []), false)
})

test('the notice is user-role but not a real user message, with a visible label and template', () => {
  const message = buildReminderMessage(5, 'test-id')
  assert.equal(message.id, 'test-id')
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, REMINDER_SOURCE_KIND)
  assert.equal(message.source.form, 'notice')
  assert.match(message.source.summary, /5 轮/)
  assert.equal(isReminderMessage(message), true)
  assert.equal(applyReporterEvent({ round: 5, lastRemindedRound: 0 }, { type: 'user/message', data: message }).lastRemindedRound, 5)
  const text = buildReminderText(5)
  assert.match(text, /已完成 5 轮/)
  for (const label of ['累计进展：', '判断：', '下一步：']) assert.ok(text.includes(label), label)
})
