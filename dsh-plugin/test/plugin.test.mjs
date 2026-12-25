import test from 'node:test'
import assert from 'node:assert/strict'
import { Config, apply } from '../index.js'
import {
  createReporterState,
  isReminderMessage,
  REMINDER_SOURCE_KIND,
  REMINDER_STATE_KEY,
  REMINDER_STATE_VERSION,
} from '../reporter-state.js'

const reply = (content = [{ type: 'text', text: 'done' }]) => ({
  type: 'assistant/message',
  data: { message: { role: 'assistant', content } },
})
const textReply = () => reply([{ type: 'text', text: 'done' }])
const toolReply = () => reply([
  { type: 'tool-call', id: 'a', name: 'x', arguments: '{}' },
  { type: 'tool-call', id: 'b', name: 'y', arguments: '{}' },
])
const reminder = () => ({
  type: 'user/message',
  data: { role: 'user', content: [], source: { kind: REMINDER_SOURCE_KIND } },
})
const realUser = () => ({
  type: 'user/message',
  data: { role: 'user', content: [], source: { kind: 'user' } },
})

function createHarness({ header = {}, interval = 5, baselineTime = 0 } = {}) {
  const listeners = new Map()
  const defs = []
  const steered = []
  let state = createReporterState()
  let liveInterval = interval
  const agent = {
    session: { header },
    steer(message) { steered.push(message) },
  }
  const ctx = {
    logger: { warn() {} },
    sessionProjections: {
      register(definition) {
        defs.push(definition)
        return Promise.resolve({
          stateOf(session) {
            assert.equal(session, agent.session)
            return state
          },
        })
      },
    },
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(listener)
      return () => {}
    },
  }
  const config = { interval: { get: () => liveInterval } }
  apply(ctx, config, { baselineTime })

  return {
    agent,
    steered,
    defs,
    listeners,
    setInterval(value) { liveInterval = value },
    commit(event) {
      assert.equal(defs.length, 1)
      state = defs[0].apply(state, event)
      return state
    },
    state() { return state },
    async preStep(messages = []) {
      const next = async () => ({ kind: 'enter', messages, startsRequestSeries: true })
      const decision = await listeners.get('agent/pre-step')[0]({
        agent,
        messages,
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
      }, next)
      assert.equal(decision.startsRequestSeries, true)
      return decision
    },
    async turnStopping() {
      await listeners.get('agent/turn-stopping')[0]({
        agent,
        turn: 1,
        signal: new AbortController().signal,
      })
    },
  }
}

function createMultiHarness(headers, interval = 5) {
  const listeners = new Map()
  const defs = []
  const steered = new Map()
  const states = new Map()
  const agents = {}
  let liveInterval = interval

  for (const [name, header] of Object.entries(headers)) {
    const agent = {
      session: { header },
      steer(message) {
        const messages = steered.get(name) ?? []
        messages.push(message)
        steered.set(name, messages)
      },
    }
    agents[name] = agent
    states.set(agent.session, createReporterState())
  }

  const ctx = {
    logger: { warn() {} },
    sessionProjections: {
      register(definition) {
        defs.push(definition)
        return Promise.resolve({
          stateOf(session) {
            const state = states.get(session)
            if (state === undefined) throw new Error('unknown Session')
            return state
          },
        })
      },
    },
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(listener)
      return () => {}
    },
  }
  apply(ctx, { interval: { get: () => liveInterval } }, { baselineTime: 0 })

  return {
    defs,
    steered,
    setInterval(value) { liveInterval = value },
    commit(name, event) {
      assert.equal(defs.length, 1)
      const agent = agents[name]
      const state = defs[0].apply(states.get(agent.session), event)
      states.set(agent.session, state)
      return state
    },
    state(name) { return states.get(agents[name].session) },
    async preStep(name, messages = []) {
      const agent = agents[name]
      const next = async () => ({ kind: 'enter', messages, startsRequestSeries: true })
      return listeners.get('agent/pre-step')[0]({
        agent,
        messages,
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
      }, next)
    },
    async turnStopping(name) {
      await listeners.get('agent/turn-stopping')[0]({
        agent: agents[name],
        turn: 1,
        signal: new AbortController().signal,
      })
    },
  }
}

test('host reminds before the reply after rounds 5 and 10 for text or tool replies', async () => {
  const harness = createHarness()
  for (let n = 1; n <= 4; n += 1) {
    harness.commit(n % 2 === 0 ? textReply() : toolReply())
    const decision = await harness.preStep()
    assert.equal(decision.messages.length, 0, `round ${n} must not remind`)
  }

  // The fifth round is a pure-text reply with no tool call; it still counts.
  harness.commit(textReply())
  assert.equal(harness.state().round, 5)
  const first = await harness.preStep()
  assert.equal(first.messages.length, 1)
  assert.equal(isReminderMessage(first.messages[0]), true)
  assert.match(first.messages[0].content[0].text, /5 轮思考/)
  harness.commit({ type: 'user/message', data: first.messages[0] })
  assert.deepEqual(harness.state(), { round: 5, lastRemindedRound: 5 })

  // The reporting reply is an ordinary persisted reply: it becomes round 6.
  harness.commit(textReply())
  assert.deepEqual(harness.state(), { round: 6, lastRemindedRound: 5 })
  assert.equal((await harness.preStep()).messages.length, 0)

  for (let n = 7; n <= 9; n += 1) {
    harness.commit(n % 2 === 0 ? toolReply() : textReply())
    assert.equal((await harness.preStep()).messages.length, 0, `round ${n} must not remind`)
  }
  harness.commit(textReply())
  const second = await harness.preStep()
  assert.equal(second.messages.length, 1)
  assert.equal(isReminderMessage(second.messages[0]), true)
  assert.match(second.messages[0].content[0].text, /10 轮思考/)
  harness.commit({ type: 'user/message', data: second.messages[0] })
  assert.deepEqual(harness.state(), { round: 10, lastRemindedRound: 10 })
})

test('host reads the live interval on each boundary and invalid values fall back to 5', async () => {
  const harness = createHarness()
  for (let n = 1; n <= 5; n += 1) {
    harness.commit(textReply())
    const decision = await harness.preStep()
    if (n === 5) harness.commit({ type: 'user/message', data: decision.messages[0] })
  }
  harness.setInterval(3)
  harness.commit(textReply()) // round 6, distance 1
  assert.equal((await harness.preStep()).messages.length, 0)
  harness.commit(textReply()) // round 7, distance 2
  assert.equal((await harness.preStep()).messages.length, 0)
  harness.commit(textReply()) // round 8, distance 3
  const decision = await harness.preStep()
  assert.equal(decision.messages.length, 1)
  assert.equal(isReminderMessage(decision.messages[0]), true)

  for (const invalid of [1, 0, -4, 1.5]) {
    const fallback = createHarness({ interval: invalid })
    for (let n = 1; n <= 4; n += 1) {
      fallback.commit(textReply())
      assert.equal((await fallback.preStep()).messages.length, 0, `invalid interval ${invalid}, round ${n}`)
    }
    fallback.commit(textReply())
    assert.equal((await fallback.preStep()).messages.length, 1, `invalid interval ${invalid} must behave as 5`)
  }
})

for (const [label, header] of [
  ['side conversation', { origin: 'side', parentSession: 'session-main', delegationDepth: 0 }],
  ['subagent', { origin: 'subagent', delegationDepth: 1 }],
  ['nested subagent', { origin: 'subagent', delegationDepth: 2 }],
]) {
  test(`host counts pure-text and tool replies once for a ${label}`, async () => {
    const harness = createHarness({ header })
    for (let n = 1; n <= 4; n += 1) {
      harness.commit(textReply())
      assert.equal((await harness.preStep()).messages.length, 0, `round ${n} must not remind`)
    }
    harness.commit(textReply())
    assert.equal(harness.state().round, 5)
    const decision = await harness.preStep()
    assert.equal(decision.messages.length, 1)
    assert.equal(isReminderMessage(decision.messages[0]), true)
    assert.match(decision.messages[0].source.summary, /5 轮思考/)
  })
}

test('turn-stopping steers a subagent after a final pure-text reply', async () => {
  const harness = createHarness({ header: { origin: 'subagent', delegationDepth: 1 } })
  for (let n = 1; n <= 5; n += 1) harness.commit(textReply())
  await harness.turnStopping()
  assert.equal(harness.steered.length, 1)
  assert.equal(isReminderMessage(harness.steered[0]), true)

  const pending = harness.steered[0]
  assert.equal((await harness.preStep([pending])).messages[0], pending)
  harness.commit({ type: 'user/message', data: pending })
  harness.commit(textReply()) // the report reply counts as round 6
  assert.deepEqual(harness.state(), { round: 6, lastRemindedRound: 5 })
  await harness.turnStopping()
  assert.equal(harness.steered.length, 1, 'round 6 must not request another reminder')
})

test('interleaved main, side and subagent sessions keep independent reply counts', async () => {
  const harness = createMultiHarness({
    main: {},
    side: { origin: 'side', parentSession: 'session-main', delegationDepth: 0 },
    subagent: { origin: 'subagent', delegationDepth: 1 },
  })
  const names = ['main', 'side', 'subagent']

  for (let round = 1; round <= 4; round += 1) {
    for (const name of names) harness.commit(name, round % 2 === 0 ? toolReply() : textReply())
  }
  for (const name of names) {
    assert.equal((await harness.preStep(name)).messages.length, 0)
    assert.equal(harness.state(name).round, 4)
  }

  harness.commit('side', textReply())
  harness.commit('subagent', toolReply())
  const sideDecision = await harness.preStep('side')
  const subagentDecision = await harness.preStep('subagent')
  assert.equal(sideDecision.messages.length, 1)
  assert.equal(subagentDecision.messages.length, 1)
  assert.equal(isReminderMessage(sideDecision.messages[0]), true)
  assert.equal(isReminderMessage(subagentDecision.messages[0]), true)

  assert.equal((await harness.preStep('main')).messages.length, 0)
  assert.equal(harness.state('main').round, 4)
  harness.commit('main', textReply())
  const mainDecision = await harness.preStep('main')
  assert.equal(mainDecision.messages.length, 1)
  assert.match(mainDecision.messages[0].source.summary, /5 轮思考/)

  harness.commit('side', { type: 'user/message', data: sideDecision.messages[0] })
  assert.deepEqual(harness.state('side'), { round: 5, lastRemindedRound: 5 })
  assert.deepEqual(harness.state('main'), { round: 5, lastRemindedRound: 0 })
  assert.deepEqual(harness.state('subagent'), { round: 5, lastRemindedRound: 0 })
})

test('report reply counts once and the next reminder waits for five total replies each time', async () => {
  const harness = createHarness()
  for (let n = 1; n <= 5; n += 1) harness.commit(textReply())
  await harness.turnStopping()
  assert.equal(harness.steered.length, 1)

  const pending = harness.steered[0]
  const decision = await harness.preStep([pending])
  assert.equal(decision.messages.length, 1)
  assert.equal(decision.messages[0], pending)
  harness.commit({ type: 'user/message', data: pending })

  // First reminder was sent at round 5; the checkpoint reply is round 6.
  harness.commit(textReply())
  assert.deepEqual(harness.state(), { round: 6, lastRemindedRound: 5 })
  await harness.turnStopping()
  assert.equal(harness.steered.length, 1)

  for (let n = 7; n <= 9; n += 1) {
    harness.commit(n === 9 ? toolReply() : textReply())
    await harness.turnStopping()
    assert.equal(harness.steered.length, 1, `round ${n} must not steer`)
  }
  harness.commit(textReply()) // round 10
  assert.deepEqual(harness.state(), { round: 10, lastRemindedRound: 5 })
  await harness.turnStopping()
  assert.equal(harness.steered.length, 2)
  assert.match(harness.steered[1].content[0].text, /10 轮思考/)
})

test('new real user message resets both counters in the Host projection', async () => {
  const harness = createHarness()
  for (let n = 1; n <= 5; n += 1) harness.commit(toolReply())
  harness.commit(reminder())
  assert.deepEqual(harness.state(), { round: 5, lastRemindedRound: 5 })
  harness.commit(realUser())
  assert.deepEqual(harness.state(), { round: 0, lastRemindedRound: 0 })
  harness.commit(toolReply())
  assert.equal((await harness.preStep()).messages.length, 0)
  assert.equal(harness.state().round, 1)
})

test('projection definition uses version 2 and starts from the baseline cutoff', async () => {
  const harness = createHarness({ baselineTime: 500 })
  assert.equal(harness.commit({ ...textReply(), time: 499 }).round, 0)
  assert.equal(harness.commit({ ...reminder(), time: 499 }).round, 0)
  assert.equal(harness.commit({ ...realUser(), time: 499 }).round, 0)
  assert.deepEqual(harness.commit({ ...textReply(), time: 500 }), { round: 1, lastRemindedRound: 0 })
  assert.equal(harness.commit({ ...realUser(), time: 501 }).round, 0)

  const definition = harness.defs[0]
  assert.equal(definition.key, REMINDER_STATE_KEY)
  assert.equal(REMINDER_STATE_VERSION, 2)
  assert.equal(definition.stateVersion, 2)
  assert.deepEqual(definition.init(), createReporterState())
  assert.equal(typeof definition.apply, 'function')
  assert.ok(definition.stateSchema)
})

test('Config defaults to 5, accepts valid integers, and marks interval volatile', () => {
  assert.equal(Config({}).interval.get(), 5)
  assert.equal(Config({ interval: 2 }).interval.get(), 2)
  assert.equal(Config({ interval: 3 }).interval.get(), 3)
  assert.throws(() => Config({ interval: 0 }), /interval/)
  assert.throws(() => Config({ interval: 1.5 }), /interval/)
  assert.equal(Config.dict.interval.meta.volatile, true)
  assert.match(Config.dict.interval.meta.description, /至少为 2/)
})
