/**
 * One-time, plugin-owned upgrade baseline for DSH.
 *
 * A projection stateVersion invalidates old cached values, but the replacement
 * is rebuilt from the complete Session log. To honour the v2 rule that old
 * counts start from zero, persist one wall-clock start time in DSH's user
 * directory (the desktop Host does not expose a profile data directory here) and
 * ignore events older than it.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const BASELINE_VERSION = 2

/** @returns {string} */
export function defaultBaselineFile() {
  return path.join(os.homedir(), '.dsh', '.reporter-reminder', 'upgrade-baseline.json')
}

/**
 * Read the existing baseline, or atomically persist a new one. If storage
 * fails, the new in-memory baseline still prevents old events from counting
 * during this run; the caller logs the warning.
 * @param {string} file
 * @param {{ warn?: (message: string, error?: unknown) => void } | undefined} logger
 * @param {() => number} now
 * @returns {number}
 */
export function loadOrCreateBaseline(file, logger, now = Date.now) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed?.version === BASELINE_VERSION
      && typeof parsed.since === 'number'
      && Number.isFinite(parsed.since)) {
      return parsed.since
    }
    logger?.warn?.('reporter-reminder: invalid upgrade baseline; starting a fresh baseline')
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      logger?.warn?.('reporter-reminder: unreadable upgrade baseline; starting a fresh baseline', error)
    }
  }

  const since = now()
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.${since}.tmp`
    fs.writeFileSync(temporary, `${JSON.stringify({ version: BASELINE_VERSION, since })}\n`, 'utf8')
    fs.renameSync(temporary, file)
  } catch (error) {
    logger?.warn?.('reporter-reminder: could not persist the upgrade baseline; this run still starts from zero', error)
  }
  return since
}
