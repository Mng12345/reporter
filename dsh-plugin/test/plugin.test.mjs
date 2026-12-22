import test from 'node:test'
import assert from 'node:assert/strict'
import { Config, apply } from '../index.js'
import {
  createReporterState,
  isReminderMessage,
  REMINDER_STATE_KEY,
} from '../reporter-state.js'

const assistant = (toolCall = true) => ({
  type: 'assistant/message',
  data: {
    message: {
      role: 'assistant',
      content: toolCall ? [{ type: 'tool-call', id: 'call', name: 'x', arguments: '{}' }] : [{ type: 'text', text: 'done' }],
    },
  },
})

function createHarness({ header = {}, interval = 5 } = {}) {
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
  apply(ctx, config)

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
  apply(ctx, { interval: { get: () => liveInterval } })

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

test('host injects before the reply after round 5 and 10 with default interval', async () => {
  const harness = createHarness()
  for (let n = 1; n <= 4; n += 1) {
    harness.commit(assistant())
    const decision = await harness.preStep()
    assert.equal(decision.messages.length, 0, `round ${n} must not remind`)
  }

  harness.commit(assistant())
  const first = await harness.preStep()
  assert.equal(first.messages.length, 1)
  assert.equal(isReminderMessage(first.messages[0]), true)
  harness.commit({ type: 'user/message', data: first.messages[0] })
  assert.deepEqual(harness.state(), { round: 5, lastRemindedRound: 5 })

  for (let n = 6; n <= 9; n += 1) {
    harness.commit(assistant())
    assert.equal((await harness.preStep()).messages.length, 0, `round ${n} must not remind`)
  }
  harness.commit(assistant())
  const second = await harness.preStep()
  assert.equal(second.messages.length, 1)
  assert.equal(isReminderMessage(second.messages[0]), true)
  harness.commit({ type: 'user/message', data: second.messages[0] })
  assert.deepEqual(harness.state(), { round: 10, lastRemindedRound: 10 })
})

test('host reads the live interval on each boundary', async () => {
  const harness = createHarness()
  for (let n = 1; n <= 5; n += 1) {
    harness.commit(assistant())
    const decision = await harness.preStep()
    if (n === 5) harness.commit({ type: 'user/message', data: decision.messages[0] })
  }
  harness.setInterval(3)
  harness.commit(assistant()) // round 6, distance 1
  assert.equal((await harness.preStep()).messages.length, 0)
  harness.commit(assistant()) // round 7, distance 2
  assert.equal((await harness.preStep()).messages.length, 0)
  harness.commit(assistant()) // round 8, distance 3
  const decision = await harness.preStep()
  assert.equal(decision.messages.length, 1)
  assert.equal(isReminderMessage(decision.messages[0]), true)
})

for (const [label, header] of [
  ['side conversation', { origin: 'side', parentSession: 'session-main', delegationDepth: 0 }],
  ['subagent', { origin: 'subagent', delegationDepth: 1 }],
  ['nested subagent', { origin: 'subagent', delegationDepth: 2 }],
]) {
  test(`host reminds ${label} sessions and non-tool replies do not advance rounds`, async () => {
    const harness = createHarness({ header })
    for (let n = 1; n <= 4; n += 1) {
      harness.commit(assistant())
      assert.equal((await harness.preStep()).messages.length, 0, `round ${n} must not remind`)
    }
    harness.commit(assistant(false))
    assert.equal(harness.state().round, 4)
    harness.commit(assistant())
    const decision = await harness.preStep()
    assert.equal(decision.messages.length, 1)
    assert.equal(isReminderMessage(decision.messages[0]), true)
    assert.match(decision.messages[0].source.summary, /5 轮/)
  })
}

test('turn-stopping steers a subagent session too', async () => {
  const harness = createHarness({ header: { origin: 'subagent', delegationDepth: 1 } })
  for (let n = 1; n <= 5; n += 1) harness.commit(assistant())
  await harness.turnStopping()
  assert.equal(harness.steered.length, 1)
  assert.equal(isReminderMessage(harness.steered[0]), true)

  const pending = harness.steered[0]
  assert.equal((await harness.preStep([pending])).messages[0], pending)
  harness.commit({ type: 'user/message', data: pending })
  await harness.turnStopping()
  assert.equal(harness.steered.length, 1)
})

test('interleaved main, side and subagent sessions keep independent counters', async () => {
  const harness = createMultiHarness({
    main: {},
    side: { origin: 'side', parentSession: 'session-main', delegationDepth: 0 },
    subagent: { origin: 'subagent', delegationDepth: 1 },
  })
  const names = ['main', 'side', 'subagent']

  for (let round = 1; round <= 4; round += 1) {
    for (const name of names) harness.commit(name, assistant())
  }
  for (const name of names) {
    assert.equal((await harness.preStep(name)).messages.length, 0)
    assert.equal(harness.state(name).round, 4)
  }

  harness.commit('side', assistant())
  harness.commit('subagent', assistant())
  const sideDecision = await harness.preStep('side')
  const subagentDecision = await harness.preStep('subagent')
  assert.equal(sideDecision.messages.length, 1)
  assert.equal(subagentDecision.messages.length, 1)
  assert.equal(isReminderMessage(sideDecision.messages[0]), true)
  assert.equal(isReminderMessage(subagentDecision.messages[0]), true)

  assert.equal((await harness.preStep('main')).messages.length, 0)
  assert.equal(harness.state('main').round, 4)
  harness.commit('main', assistant())
  const mainDecision = await harness.preStep('main')
  assert.equal(mainDecision.messages.length, 1)
  assert.match(mainDecision.messages[0].source.summary, /5 轮/)

  harness.commit('side', { type: 'user/message', data: sideDecision.messages[0] })
  assert.deepEqual(harness.state('side'), { round: 5, lastRemindedRound: 5 })
  assert.deepEqual(harness.state('main'), { round: 5, lastRemindedRound: 0 })
  assert.deepEqual(harness.state('subagent'), { round: 5, lastRemindedRound: 0 })
})

test('turn-stopping steers one notice and pre-step does not duplicate it', async () => {
  const harness = createHarness()
  for (let n = 1; n <= 5; n += 1) harness.commit(assistant())
  await harness.turnStopping()
  assert.equal(harness.steered.length, 1)
  assert.equal(isReminderMessage(harness.steered[0]), true)

  const pending = harness.steered[0]
  const decision = await harness.preStep([pending])
  assert.equal(decision.messages.length, 1)
  assert.equal(decision.messages[0], pending)

  // After the steered message is committed, a repeated stop has nothing to do.
  harness.commit({ type: 'user/message', data: pending })
  await harness.turnStopping()
  assert.equal(harness.steered.length, 1)
})

test('new user message resets both counters in the Host projection', async () => {
  const harness = createHarness()
  for (let n = 1; n <= 5; n += 1) harness.commit(assistant())
  const decision = await harness.preStep()
  harness.commit({ type: 'user/message', data: decision.messages[0] })
  assert.equal(harness.state().round, 5)
  harness.commit({ type: 'user/message', data: { role: 'user', content: [], source: { kind: 'user' } } })
  assert.deepEqual(harness.state(), { round: 0, lastRemindedRound: 0 })
})

test('projection definition is registered with the expected key and init', () => {
  const harness = createHarness()
  const definition = harness.defs[0]
  assert.equal(definition.key, REMINDER_STATE_KEY)
  assert.deepEqual(definition.init(), createReporterState())
  assert.equal(typeof definition.apply, 'function')
  assert.equal(definition.stateVersion, 1)
  assert.ok(definition.stateSchema)
})

test('Config schema defaults to 5, accepts positive integers, and marks interval volatile', () => {
  assert.equal(Config({}).interval.get(), 5)
  assert.equal(Config({ interval: 3 }).interval.get(), 3)
  assert.throws(() => Config({ interval: 0 }), /interval/)
  assert.throws(() => Config({ interval: 1.5 }), /interval/)
  assert.equal(Config.dict.interval.meta.volatile, true)
})
