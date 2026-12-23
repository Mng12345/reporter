import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DEFAULT_INTERVAL } from './reporter-core.mjs'

/**
 * Resolve a positive integer from a CLI value, environment value or JSON
 * number. Returns null for placeholders and invalid values.
 * @param {unknown} value
 */
export function parseIntervalValue(value) {
  if (typeof value === 'string' && value.trim() !== '') value = Number(value)
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null
}

export function resolveDataDir(env = process.env) {
  return env.ZCODE_PLUGIN_DATA
    || env.CLAUDE_PLUGIN_DATA
    || path.join(tmpdir(), 'zcode-reporter-reminder-data')
}

/**
 * Priority: --interval argument, ZCode-injected option env vars, explicit
 * REPORTER_REMINDER_INTERVAL, then an optional settings.json in the plugin
 * data directory. Invalid/unsubstituted values are ignored.
 */
export function resolveInterval({ args = [], env = process.env, dataDir } = {}) {
  let argValue
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--interval' && i + 1 < args.length) argValue = args[i + 1]
  }
  const candidates = [
    argValue,
    env.CLAUDE_PLUGIN_OPTION_INTERVAL,
    env.ZCODE_PLUGIN_OPTION_INTERVAL,
    env.REPORTER_REMINDER_INTERVAL,
  ]
  for (const candidate of candidates) {
    const value = parseIntervalValue(candidate)
    if (value !== null) return value
  }
  if (dataDir) {
    try {
      const settings = JSON.parse(readFileSync(path.join(dataDir, 'settings.json'), 'utf8'))
      const value = parseIntervalValue(settings?.interval)
      if (value !== null) return value
    } catch {
      // No manual settings file is fine; the manifest default applies.
    }
  }
  return DEFAULT_INTERVAL
}
