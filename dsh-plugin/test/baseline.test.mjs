import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BASELINE_VERSION, defaultBaselineFile, loadOrCreateBaseline } from '../baseline.js'

function tempFile() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'reporter-baseline-'))
  return { dir, file: path.join(dir, 'nested', 'upgrade-baseline.json') }
}

test('default baseline lives in the DSH user directory', () => {
  assert.equal(defaultBaselineFile(), path.join(os.homedir(), '.dsh', '.reporter-reminder', 'upgrade-baseline.json'))
})

test('baseline is persisted once and reused across plugin reloads', (t) => {
  const { dir, file } = tempFile()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const warnings = []
  const logger = { warn: (message, error) => warnings.push({ message, error }) }
  assert.equal(loadOrCreateBaseline(file, logger, () => 123456), 123456)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: BASELINE_VERSION, since: 123456 })
  assert.equal(loadOrCreateBaseline(file, logger, () => 999999), 123456)
  assert.equal(warnings.length, 0)
})

test('missing, corrupt, or old-version baselines start fresh with a warning when needed', (t) => {
  const { dir, file } = tempFile()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const warnings = []
  const logger = { warn: (message) => warnings.push(message) }
  assert.equal(loadOrCreateBaseline(file, logger, () => 100), 100)
  assert.equal(warnings.length, 0)

  writeFileSync(file, '{broken', 'utf8')
  assert.equal(loadOrCreateBaseline(file, logger, () => 200), 200)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /unreadable upgrade baseline/)

  writeFileSync(file, JSON.stringify({ version: 1, since: 50 }), 'utf8')
  assert.equal(loadOrCreateBaseline(file, logger, () => 300), 300)
  assert.equal(warnings.length, 2)
  assert.match(warnings[1], /invalid upgrade baseline/)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: BASELINE_VERSION, since: 300 })
})

test('unwritable baseline storage does not throw and still returns the fresh cutoff', (t) => {
  const { dir } = tempFile()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // Passing the directory itself as the file makes both read and write fail.
  const warnings = []
  const logger = { warn: (message) => warnings.push(message) }
  assert.equal(loadOrCreateBaseline(dir, logger, () => 4242), 4242)
  assert.ok(warnings.some((message) => /could not persist/.test(message)))
})
