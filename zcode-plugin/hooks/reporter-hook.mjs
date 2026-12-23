#!/usr/bin/env node
import { handleHookEvent } from '../lib/hook-handler.mjs'
import { resolveDataDir, resolveInterval } from '../lib/runtime-config.mjs'

async function readStdin() {
  process.stdin.setEncoding('utf8')
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  return raw
}

async function main() {
  const raw = await readStdin()
  if (raw.trim().length === 0) return
  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    process.stderr.write('[reporter-reminder] hook stdin was not valid JSON\n')
    return
  }

  const args = process.argv.slice(2)
  const dataDir = resolveDataDir(process.env)
  const interval = resolveInterval({ args, env: process.env, dataDir })
  const result = handleHookEvent(payload, { dataDir, interval })
  if (result.warning) process.stderr.write(`[reporter-reminder] ${result.warning}\n`)
  if (result.output !== null && result.output !== undefined) {
    process.stdout.write(JSON.stringify(result.output))
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`[reporter-reminder] ${message}\n`)
  process.exitCode = 0
})
