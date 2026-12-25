import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_INTERVAL,
  MIN_INTERVAL,
  REMINDER_SOURCE_KIND,
  applyReporterEvent,
  buildReminderMessage,
  buildReminderText,
  createReporterState,
  isReminderDue,
  isReminderMessage,
  normalizeInterval,
  shouldInjectReminder,
} from '../reporter-state.js'

const assistant = (content = [{ type: 'text', text: 'done' }], time) => ({
  type: 'assistant/message',
  ...(time === undefined ? {} : { time }),
  data: { message: { role: 'assistant', content } },
})
const textAssistant = (time) => assistant([{ type: 'text', text: 'done' }], time)
const toolAssistant = (time) => assistant([
  { type: 'tool-call', id: 'a', name: 'x', arguments: '{}' },
  { type: 'tool-call', id: 'b', name: 'y', arguments: '{}' },
], time)
const user = (sourceKind = 'user') => ({
  type: 'user/message',
  data: { role: 'user', content: [], source: { kind: sourceKind } },
})
const reminder = () => ({
  type: 'user/message',
  data: { role: 'user', content: [], source: { kind: REMINDER_SOURCE_KIND } },
})

test('defaults, minimum interval, and coercion', () => {
  assert.equal(DEFAULT_INTERVAL, 5)
  assert.equal(MIN_INTERVAL, 2)
  assert.equal(normalizeInterval(undefined), 5)
  assert.equal(normalizeInterval(0), 5)
  assert.equal(normalizeInterval(1), 5)
  assert.equal(normalizeInterval(-3), 5)
  assert.equal(normalizeInterval(1.5), 5)
  assert.equal(normalizeInterval('2'), 5)
  assert.equal(normalizeInterval(2), 2)
  assert.equal(normalizeInterval(3), 3)
  assert.equal(normalizeInterval(12), 12)
  assert.deepEqual(createReporterState(), { round: 0, lastRemindedRound: 0 })
})

test('every committed assistant reply counts once, regardless of blocks or tools', () => {
  const s0 = createReporterState()
  assert.equal(applyReporterEvent(s0, { type: 'assistant/attempt', data: {} }), s0)
  assert.equal(applyReporterEvent(s0, { type: 'tool/result', data: {} }), s0)

  const text = applyReporterEvent(s0, textAssistant())
  assert.notEqual(text, s0)
  assert.deepEqual(text, { round: 1, lastRemindedRound: 0 })
  assert.deepEqual(s0, { round: 0, lastRemindedRound: 0 })

  // No reasoning block, no text, or many tool calls still count once per reply.
  const noReasoning = applyReporterEvent(text, assistant([{ type: 'text', text: 'plain' }]))
  assert.equal(noReasoning.round, 2)
  const toolOnly = applyReporterEvent(noReasoning, toolAssistant())
  assert.equal(toolOnly.round, 3)
  const partial = applyReporterEvent(toolOnly, {
    type: 'assistant/message',
    data: { interrupted: true, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'part' }] } },
  })
  assert.equal(partial.round, 4)
  assert.equal(applyReporterEvent(partial, assistant([])).round, 5)
})

test('real user messages reset; plugin notices, checkpoints and other sources do not', () => {
  let state = { round: 3, lastRemindedRound: 0 }
  for (const source of ['compact-checkpoint', 'some-plugin', 'tool']) {
    assert.equal(applyReporterEvent(state, user(source)), state)
  }
  assert.equal(applyReporterEvent(state, { type: 'user/message', data: { role: 'user', content: [] } }), state)

  state = { round: 3, lastRemindedRound: 0 }
  assert.deepEqual(applyReporterEvent(state, user()), { round: 0, lastRemindedRound: 0 })
  const alreadyReset = createReporterState()
  assert.equal(applyReporterEvent(alreadyReset, user()), alreadyReset)
})

test('a committed notice records the reminder without changing the count', () => {
  assert.deepEqual(applyReporterEvent({ round: 5, lastRemindedRound: 0 }, reminder()), { round: 5, lastRemindedRound: 5 })
  const marked = { round: 5, lastRemindedRound: 5 }
  assert.equal(applyReporterEvent(marked, reminder()), marked)
  assert.equal(isReminderMessage({ source: { kind: 'user' } }), false)
  assert.equal(isReminderMessage({ source: { kind: REMINDER_SOURCE_KIND } }), true)
})

test('due is based on counted replies since the last notice, with minimum interval 2', () => {
  assert.equal(isReminderDue({ round: 0, lastRemindedRound: 0 }, 5), false)
  assert.equal(isReminderDue({ round: 4, lastRemindedRound: 0 }, 5), false)
  assert.equal(isReminderDue({ round: 5, lastRemindedRound: 0 }, 5), true)
  assert.equal(isReminderDue({ round: 5, lastRemindedRound: 5 }, 5), false)
  assert.equal(isReminderDue({ round: 9, lastRemindedRound: 5 }, 5), false)
  assert.equal(isReminderDue({ round: 10, lastRemindedRound: 5 }, 5), true)
  assert.equal(isReminderDue({ round: 8, lastRemindedRound: 5 }, 3), true)
  assert.equal(isReminderDue({ round: 7, lastRemindedRound: 5 }, 3), false)
  assert.equal(isReminderDue({ round: 7, lastRemindedRound: 5 }, 2), true)
  assert.equal(isReminderDue({ round: 6, lastRemindedRound: 5 }, 2), false)
  for (const invalid of [1, 0, -1, 1.5, '2', undefined]) {
    assert.equal(isReminderDue({ round: 4, lastRemindedRound: 0 }, invalid), false)
    assert.equal(isReminderDue({ round: 5, lastRemindedRound: 0 }, invalid), true)
  }
})

test('five-round cadence includes reminder replies as ordinary counted replies', () => {
  let state = createReporterState()
  const remindedAt = []
  for (let reply = 1; reply <= 16; reply += 1) {
    state = applyReporterEvent(state, reply % 3 === 0 ? toolAssistant() : textAssistant())
    if (shouldInjectReminder(state, 5, [])) {
      remindedAt.push(reply)
      state = applyReporterEvent(state, reminder())
    }
  }
  assert.deepEqual(remindedAt, [5, 10, 15])
  assert.deepEqual(state, { round: 16, lastRemindedRound: 15 })

  // The reply after the first reminder is an ordinary reply and becomes round 6.
  let report = applyReporterEvent({ round: 5, lastRemindedRound: 5 }, textAssistant())
  assert.deepEqual(report, { round: 6, lastRemindedRound: 5 })
  assert.equal(isReminderDue(report, 5), false)
})

test('interval 2 counts the reporting reply but does not retrigger on it', () => {
  let state = createReporterState()
  const remindedAt = []
  for (let reply = 1; reply <= 12; reply += 1) {
    state = applyReporterEvent(state, textAssistant())
    if (isReminderDue(state, 2)) {
      remindedAt.push(reply)
      state = applyReporterEvent(state, reminder())
    }
  }
  assert.deepEqual(remindedAt, [2, 4, 6, 8, 10, 12])
  assert.deepEqual(state, { round: 12, lastRemindedRound: 12 })
})

test('an upgrade baseline ignores every older event and counts events from the baseline onward', () => {
  const options = { sinceTime: 1000 }
  const before = { round: 4, lastRemindedRound: 0 }
  for (const event of [
    { ...textAssistant(), time: 999 },
    { ...toolAssistant(), time: 10 },
    { ...reminder(), time: 999 },
    { ...user(), time: 999 },
    { type: 'assistant/attempt', time: 999, data: {} },
  ]) {
    assert.equal(applyReporterEvent(before, event, options), before)
  }
  const firstNew = applyReporterEvent(createReporterState(), { ...textAssistant(), time: 1000 }, options)
  assert.deepEqual(firstNew, { round: 1, lastRemindedRound: 0 })
  assert.deepEqual(applyReporterEvent(firstNew, { ...user(), time: 1001 }, options), { round: 0, lastRemindedRound: 0 })
  assert.equal(applyReporterEvent(createReporterState(), textAssistant(), options).round, 1)
})

test('no duplicate notice when the entering messages already contain one', () => {
  const due = { round: 5, lastRemindedRound: 0 }
  assert.equal(shouldInjectReminder(due, 5, []), true)
  assert.equal(shouldInjectReminder(due, 5, undefined), true)
  assert.equal(shouldInjectReminder(due, 5, [{ role: 'user', content: [], source: { kind: 'other' } }]), true)
  assert.equal(shouldInjectReminder(due, 5, [reminder().data]), false)
  assert.equal(shouldInjectReminder({ round: 4, lastRemindedRound: 0 }, 5, []), false)
})

test('the notice asks for the checkpoint first and then the original task', () => {
  const message = buildReminderMessage(5, 'test-id')
  assert.equal(message.id, 'test-id')
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, REMINDER_SOURCE_KIND)
  assert.equal(message.source.form, 'notice')
  assert.match(message.source.summary, /5 轮思考/)
  assert.equal(isReminderMessage(message), true)
  assert.equal(applyReporterEvent({ round: 5, lastRemindedRound: 0 }, { type: 'user/message', data: message }).lastRemindedRound, 5)
  const text = buildReminderText(5)
  assert.match(text, /已完成 5 轮思考/)
  assert.match(text, /每条助手回复计 1 轮，无论是否调用工具/)
  assert.match(text, /在下一条回复开头先写出三行检查点，再继续原来的任务/)
  assert.doesNotMatch(text, /含工具调用的回复/)
  for (const label of ['累计进展：', '判断：', '下一步：']) assert.ok(text.includes(label), label)
})
