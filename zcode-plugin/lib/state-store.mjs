import { createHash } from 'node:crypto'
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { createReporterState } from './reporter-core.mjs'

export const REPORTER_STATE_VERSION = 1

const LOCK_WAIT_MS = 3000
const STALE_LOCK_MS = 30000
const sleeper = new Int32Array(new SharedArrayBuffer(4))

function sleepSync(ms) {
  Atomics.wait(sleeper, 0, 0, ms)
}

export function stateFilePath(dataDir, sessionId) {
  const digest = createHash('sha256').update(sessionId).digest('hex')
  return path.join(dataDir, 'sessions', `${digest}.json`)
}

export function createZcodeReporterState() {
  return {
    ...createReporterState(),
    version: REPORTER_STATE_VERSION,
    lastCountedMessageKey: null,
  }
}

function normalizeState(value) {
  if (value === null || typeof value !== 'object') return null
  if (value.version !== REPORTER_STATE_VERSION) return null
  const { round, lastRemindedRound, lastCountedMessageKey } = value
  if (!Number.isInteger(round) || round < 0) return null
  if (!Number.isInteger(lastRemindedRound) || lastRemindedRound < 0 || lastRemindedRound > round) return null
  if (lastCountedMessageKey !== undefined && lastCountedMessageKey !== null
    && (typeof lastCountedMessageKey !== 'string' || lastCountedMessageKey.length === 0)) return null
  return {
    version: REPORTER_STATE_VERSION,
    round,
    lastRemindedRound,
    lastCountedMessageKey: lastCountedMessageKey ?? null,
  }
}

function acquireLock(lockPath) {
  const startedAt = Date.now()
  while (true) {
    try {
      return openSync(lockPath, 'wx')
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > STALE_LOCK_MS) {
          unlinkSync(lockPath)
          continue
        }
      } catch {
        // A lock owner may have released the lock between the two calls.
      }
      if (Date.now() - startedAt > LOCK_WAIT_MS) {
        throw new Error('Timed out waiting for the reporter state lock')
      }
      sleepSync(20)
    }
  }
}

function writeState(filePath, state) {
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(temporaryPath, JSON.stringify(state), 'utf8')
    renameSync(temporaryPath, filePath)
  } catch (error) {
    try { unlinkSync(temporaryPath) } catch {}
    throw error
  }
}

/**
 * Lock one session, load/sanitize its state, let mutate return
 * { state?, output?, warning? }, and persist the resulting state.
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {(state: ReturnType<typeof createZcodeReporterState>) => { state?: ReturnType<typeof createZcodeReporterState>, output?: unknown, warning?: string }} mutate
 */
export function withReporterState(dataDir, sessionId, mutate) {
  const filePath = stateFilePath(dataDir, sessionId)
  mkdirSync(path.dirname(filePath), { recursive: true })
  const lockPath = `${filePath}.lock`
  const lockFd = acquireLock(lockPath)
  let loadWarning
  try {
    let state = createZcodeReporterState()
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      const normalized = normalizeState(parsed)
      if (normalized === null) loadWarning = 'invalid reporter state; starting a fresh count'
      else state = normalized
    } catch (error) {
      if (error?.code !== 'ENOENT') loadWarning = 'unreadable reporter state; starting a fresh count'
    }
    const outcome = mutate(state) ?? {}
    const nextState = outcome.state ?? state
    writeState(filePath, nextState)
    const warning = [loadWarning, outcome.warning].filter(Boolean).join('; ') || undefined
    return { ...outcome, state: nextState, warning }
  } finally {
    try { closeSync(lockFd) } catch {}
    try { unlinkSync(lockPath) } catch {}
  }
}

export function readReporterState(dataDir, sessionId) {
  try {
    return normalizeState(JSON.parse(readFileSync(stateFilePath(dataDir, sessionId), 'utf8')))
      ?? createZcodeReporterState()
  } catch {
    return createZcodeReporterState()
  }
}
