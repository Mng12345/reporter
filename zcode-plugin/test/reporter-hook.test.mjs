import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { handleHookEvent } from '../lib/hook-handler.mjs'
import { resolveInterval, parseIntervalValue, resolveDataDir } from '../lib/runtime-config.mjs'
import { readReporterState, stateFilePath } from '../lib/state-store.mjs'
import { findToolMessageKeyInEntries } from '../lib/transcript.mjs'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const hookPath = path.join(pluginRoot, 'hooks', 'reporter-hook.mjs')

function core(state) {
  return { round: state.round, lastRemindedRound: state.lastRemindedRound }
}

function createHarness(t, { interval = 5, sessionId = 'session-test' } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'zcode-reporter-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const transcriptPath = path.join(dir, 'transcript.jsonl')
  writeFileSync(transcriptPath, '')
  const entries = []
  let seq = 0

  function writeTranscript() {
    writeFileSync(transcriptPath, entries.map((entry) => JSON.stringify(entry)).join('\n'))
  }
  function clearTranscript() {
    writeFileSync(transcriptPath, '')
  }
  function addRound({ toolIds, messageId } = {}) {
    seq += 1
    const ids = toolIds ?? [`tool_${seq}`]
    const msgId = messageId ?? `msg_${seq}`
    entries.push({
      type: 'assistant',
      uuid: `entry_${seq}`,
      message: {
        id: msgId,
        role: 'assistant',
        content: ids.map((id) => ({ type: 'tool_use', id, name: 'Read', input: {} })),
      },
    })
    writeTranscript()
    return { toolIds: ids, messageId: msgId }
  }
  function emit(event, extra = {}, overrides = {}) {
    return handleHookEvent({
      session_id: overrides.sessionId ?? sessionId,
      hook_event_name: event,
      transcript_path: transcriptPath,
      cwd: 'C:/work',
      ...extra,
    }, { dataDir: dir, interval: overrides.interval ?? interval })
  }
  const pre = (toolId, overrides) => emit('PreToolUse', {
    tool_use_id: toolId, tool_name: 'Read', tool_input: {},
  }, overrides)
  const post = (toolId, overrides) => emit('PostToolUse', {
    tool_use_id: toolId, tool_name: 'Read', tool_input: {}, tool_response: 'ok',
  }, overrides)
  const state = (sid = sessionId) => readReporterState(dir, sid)

  return { dir, transcriptPath, entries, addRound, writeTranscript, clearTranscript, emit, pre, post, state, sessionId }
}

test('reminds on the fifth tool-using round and does not duplicate for the same message', (t) => {
  const h = createHarness(t)
  for (let n = 1; n <= 4; n += 1) {
    const { toolIds } = h.addRound()
    assert.equal(h.pre(toolIds[0]).output, null, `round ${n} must not remind`)
  }

  const fifth = h.addRound()
  const result = h.pre(fifth.toolIds[0])
  assert.equal(result.output.hookSpecificOutput.hookEventName, 'PreToolUse')
  assert.match(result.output.hookSpecificOutput.additionalContext, /已完成 5 轮/)
  for (const label of ['累计进展：', '判断：', '下一步：']) {
    assert.ok(result.output.hookSpecificOutput.additionalContext.includes(label), label)
  }
  assert.equal(core(h.state()).round, 5)
  assert.equal(core(h.state()).lastRemindedRound, 5)

  assert.equal(h.post(fifth.toolIds[0]).output, null)
  assert.equal(core(h.state()).round, 5)

  for (let n = 6; n <= 9; n += 1) {
    const { toolIds } = h.addRound()
    assert.equal(h.pre(toolIds[0]).output, null, `round ${n} must not remind`)
  }
  const tenth = h.addRound()
  assert.match(h.pre(tenth.toolIds[0]).output.hookSpecificOutput.additionalContext, /已完成 10 轮/)
  assert.equal(core(h.state()).round, 10)
  assert.equal(core(h.state()).lastRemindedRound, 10)
})

test('parallel tool calls in one assistant message count as one round', (t) => {
  const h = createHarness(t)
  const first = h.addRound({ toolIds: ['tool_a', 'tool_b', 'tool_c'] })
  for (const toolId of first.toolIds) {
    assert.equal(h.pre(toolId).output, null)
    assert.equal(h.post(toolId).output, null)
  }
  assert.equal(core(h.state()).round, 1)
  assert.equal(core(h.state()).lastRemindedRound, 0)

  for (let n = 0; n < 3; n += 1) {
    const { toolIds } = h.addRound()
    assert.equal(h.pre(toolIds[0]).output, null)
  }
  const fifth = h.addRound()
  assert.match(h.pre(fifth.toolIds[0], { interval: 5 }).output.hookSpecificOutput.additionalContext, /已完成 5 轮/)
})

test('a real user prompt resets only its session; another session keeps counting', (t) => {
  const h = createHarness(t)
  for (let n = 1; n <= 4; n += 1) {
    const { toolIds } = h.addRound()
    assert.equal(h.pre(toolIds[0]).output, null)
  }
  assert.equal(core(h.state()).round, 4)
  assert.equal(h.emit('UserPromptSubmit', { prompt: 'another request' }).output, null)
  assert.equal(core(h.state()).round, 0)

  const next = h.addRound()
  assert.equal(h.pre(next.toolIds[0]).output, null)
  assert.equal(core(h.state()).round, 1)

  const other = h.addRound({ toolIds: ['other_session_tool'] })
  assert.equal(h.pre(other.toolIds[0], { sessionId: 'other-session' }).output, null)
  assert.equal(core(h.state('other-session')).round, 1)
  assert.equal(core(h.state()).round, 1)
})

test('PostToolUse is a fallback when PreToolUse could not identify the message', (t) => {
  const h = createHarness(t, { interval: 2 })
  const first = h.addRound({ toolIds: ['post_fallback'] })
  h.clearTranscript()
  const missed = h.pre(first.toolIds[0])
  assert.equal(missed.output, null)
  assert.match(missed.warning, /could not resolve/)
  assert.equal(core(h.state()).round, 0)

  h.writeTranscript()
  assert.equal(h.post(first.toolIds[0]).output, null)
  assert.equal(core(h.state()).round, 1)

  const second = h.addRound()
  assert.match(h.pre(second.toolIds[0]).output.hookSpecificOutput.additionalContext, /已完成 2 轮/)
})

test('a failed tool still counts, and PostToolUseFailure returns the matching event name', (t) => {
  const h = createHarness(t, { interval: 1 })
  const first = h.addRound({ toolIds: ['failed_tool'] })
  h.clearTranscript()
  assert.equal(h.pre(first.toolIds[0]).output, null)
  h.writeTranscript()
  const result = h.emit('PostToolUseFailure', {
    tool_use_id: first.toolIds[0], tool_name: 'Read', tool_input: {}, error: 'failed',
  })
  assert.equal(result.output.hookSpecificOutput.hookEventName, 'PostToolUseFailure')
  assert.match(result.output.hookSpecificOutput.additionalContext, /已完成 1 轮/)
  assert.equal(core(h.state()).lastRemindedRound, 1)
})

test('Stop acts as a fallback when a changed interval makes a prior round due', (t) => {
  const h = createHarness(t, { interval: 10 })
  for (let n = 1; n <= 5; n += 1) {
    const { toolIds } = h.addRound()
    assert.equal(h.pre(toolIds[0]).output, null)
  }
  assert.equal(core(h.state()).round, 5)
  const stopped = h.emit('Stop', { last_assistant_message: 'done' }, { interval: 3 })
  assert.equal(stopped.output.decision, 'block')
  assert.match(stopped.output.reason, /已完成 5 轮/)
  assert.equal(core(h.state()).lastRemindedRound, 5)
  assert.equal(h.emit('Stop', {}, { interval: 3 }).output, null)
})

test('missing or unreadable transcripts fail open without changing the count', (t) => {
  const h = createHarness(t)
  const missing = h.emit('PreToolUse', { tool_use_id: 'no_transcript', transcript_path: 'Z:/does/not/exist' })
  assert.equal(missing.output, null)
  assert.match(missing.warning, /could not resolve/)
  const absentField = handleHookEvent({
    session_id: h.sessionId, hook_event_name: 'PreToolUse', transcript_path: h.transcriptPath,
  }, { dataDir: h.dir, interval: 5 })
  assert.equal(absentField.output, null)
  assert.match(absentField.warning, /no transcript_path or tool_use_id/)
  assert.equal(core(h.state()).round, 0)
})

test('corrupt state starts a fresh count and still reports a diagnostic', (t) => {
  const h = createHarness(t)
  for (let n = 1; n <= 4; n += 1) {
    const { toolIds } = h.addRound()
    assert.equal(h.pre(toolIds[0]).output, null)
  }
  writeFileSync(stateFilePath(h.dir, h.sessionId), '{not-json', 'utf8')
  const next = h.addRound()
  const result = h.pre(next.toolIds[0])
  assert.equal(result.output, null)
  assert.match(result.warning, /unreadable reporter state/)
  assert.equal(core(h.state()).round, 1)
})

test('transcript lookup supports message ids, entry uuids, tool-call variants, and ignores results', () => {
  const entries = [
    { type: 'user', uuid: 'user-entry', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'result-id' }] } },
    { type: 'assistant', message: { id: 'msg-id', role: 'assistant', content: [{ type: 'tool_use', id: 'with-id' }] } },
    { type: 'assistant', uuid: 'entry-uuid', message: { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'with-uuid' }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'toolUse', id: 'with-hash' }] } },
  ]
  assert.equal(findToolMessageKeyInEntries(entries, 'with-id'), 'id:msg-id')
  assert.equal(findToolMessageKeyInEntries(entries, 'with-uuid'), 'entry:entry-uuid')
  assert.match(findToolMessageKeyInEntries(entries, 'with-hash'), /^content:/)
  assert.equal(findToolMessageKeyInEntries(entries, 'result-id'), null)
  assert.equal(findToolMessageKeyInEntries(entries, 'unknown'), null)
})

test('interval parsing, environment priority and manual settings fallback', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'zcode-reporter-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.equal(parseIntervalValue('${user_config.interval}'), null)
  assert.equal(parseIntervalValue('3'), 3)
  assert.equal(parseIntervalValue(0), null)
  assert.equal(parseIntervalValue(1.5), null)
  assert.equal(parseIntervalValue(true), null)
  assert.equal(resolveInterval({ args: ['--interval', '7'], env: { CLAUDE_PLUGIN_OPTION_INTERVAL: '8' }, dataDir: dir }), 7)
  assert.equal(resolveInterval({ args: ['--interval', '${user_config.interval}'], env: { CLAUDE_PLUGIN_OPTION_INTERVAL: '8' }, dataDir: dir }), 8)
  writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ interval: 4 }), 'utf8')
  assert.equal(resolveInterval({ env: {}, dataDir: dir }), 4)
  assert.equal(resolveInterval({ env: { REPORTER_REMINDER_INTERVAL: '6' }, dataDir: dir }), 6)
  assert.equal(resolveInterval({ env: {} }), 5)
  const original = process.env.ZCODE_PLUGIN_DATA
  process.env.ZCODE_PLUGIN_DATA = dir
  assert.equal(resolveDataDir(process.env), dir)
  if (original === undefined) delete process.env.ZCODE_PLUGIN_DATA
  else process.env.ZCODE_PLUGIN_DATA = original
})

test('manifest and hooks file match the documented ZCode plugin shape', () => {
  const manifest = JSON.parse(readFileSync(path.join(pluginRoot, '.zcode-plugin', 'plugin.json'), 'utf8'))
  assert.equal(manifest.name, 'reporter-reminder')
  assert.match(manifest.name, /^[a-z0-9][a-z0-9._-]{0,127}$/)
  assert.equal(manifest.userConfig.interval.default, 5)
  const hooksFile = JSON.parse(readFileSync(path.join(pluginRoot, 'hooks', 'hooks.json'), 'utf8'))
  assert.deepEqual(Object.keys(hooksFile.hooks).sort(), [
    'PostToolUse', 'PostToolUseFailure', 'PreToolUse', 'Stop', 'UserPromptSubmit',
  ])
  for (const groups of Object.values(hooksFile.hooks)) {
    for (const group of groups) {
      for (const hook of group.hooks) {
        assert.equal(hook.type, 'process')
        assert.equal(hook.command, 'node')
        assert.equal(hook.args[0], '${ZCODE_PLUGIN_ROOT}/hooks/reporter-hook.mjs')
      }
    }
  }
  const marketplace = JSON.parse(readFileSync(path.resolve(pluginRoot, '..', 'marketplace.json'), 'utf8'))
  assert.equal(marketplace.plugins[0].source, './zcode-plugin')
  assert.equal(marketplace.plugins[0].version, manifest.version)
})

test('hook CLI writes only protocol JSON and always exits 0 on bad input', (t) => {
  const h = createHarness(t)
  const { toolIds } = h.addRound()
  const env = {
    ...process.env,
    ZCODE_PLUGIN_DATA: h.dir,
    CLAUDE_PLUGIN_DATA: '',
    CLAUDE_PLUGIN_OPTION_INTERVAL: '',
    ZCODE_PLUGIN_OPTION_INTERVAL: '',
    REPORTER_REMINDER_INTERVAL: '',
  }
  const payload = {
    session_id: h.sessionId,
    hook_event_name: 'PreToolUse',
    transcript_path: h.transcriptPath,
    tool_use_id: toolIds[0],
    tool_name: 'Read',
    tool_input: {},
  }
  const result = spawnSync(process.execPath, [hookPath, '--interval', '1'], {
    input: JSON.stringify(payload), encoding: 'utf8', env,
  })
  assert.equal(result.status, 0)
  assert.equal(result.stderr, '')
  const parsed = JSON.parse(result.stdout)
  assert.equal(parsed.hookSpecificOutput.hookEventName, 'PreToolUse')
  assert.match(parsed.hookSpecificOutput.additionalContext, /已完成 1 轮/)

  const malformed = spawnSync(process.execPath, [hookPath], {
    input: 'not valid json', encoding: 'utf8', env,
  })
  assert.equal(malformed.status, 0)
  assert.equal(malformed.stdout, '')
  assert.match(malformed.stderr, /not valid JSON/)
})
