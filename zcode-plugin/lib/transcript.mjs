import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

function toolUseIdOfBlock(block) {
  if (block === null || typeof block !== 'object') return null
  if (typeof block.type !== 'string') return null
  const type = block.type.toLowerCase()
  if (!['tool_use', 'tool-use', 'tooluse', 'tool_call', 'tool-call', 'toolcall'].includes(type)) return null
  const id = block.id ?? block.tool_use_id ?? block.toolUseId ?? block.toolCallId ?? block.tool_call_id
  return typeof id === 'string' && id.length > 0 ? id : null
}

function keyForMessage(message, entry) {
  for (const candidate of [message.id, message.messageId, message.uuid]) {
    if (typeof candidate === 'string' && candidate.length > 0) return `id:${candidate}`
  }
  for (const candidate of [entry?.uuid, entry?.messageId, entry?.id]) {
    if (typeof candidate === 'string' && candidate.length > 0) return `entry:${candidate}`
  }
  const toolIds = message.content
    .map(toolUseIdOfBlock)
    .filter(Boolean)
    .sort()
  if (toolIds.length > 0) {
    return `content:${createHash('sha256').update(toolIds.join('|')).digest('hex').slice(0, 24)}`
  }
  return null
}

/**
 * Find the assistant message that owns a tool_use/tool-call block. The whole
 * record is searched because transcript formats may wrap the message object
 * (for example as { type: "assistant", message: { ... } }).
 * @param {unknown[]} entries
 * @param {string} toolUseId
 * @returns {string | null}
 */
export function findToolMessageKeyInEntries(entries, toolUseId) {
  if (!Array.isArray(entries) || typeof toolUseId !== 'string' || toolUseId.length === 0) return null
  const keys = []

  function visit(value, entry, depth) {
    if (value === null || typeof value !== 'object' || depth > 12) return
    if (Array.isArray(value)) {
      for (const child of value) visit(child, entry, depth + 1)
      return
    }
    if (Array.isArray(value.content)
      && value.content.some((block) => toolUseIdOfBlock(block) === toolUseId)) {
      const key = keyForMessage(value, entry)
      if (key !== null) keys.push(key)
      return
    }
    for (const child of Object.values(value)) visit(child, entry, depth + 1)
  }

  for (const entry of entries) visit(entry, entry, 0)
  return keys.length > 0 ? keys[keys.length - 1] : null
}

/**
 * Read the temporary JSONL transcript and identify the message containing the
 * given tool call. Returns null when unavailable or not identifiable.
 */
export function findToolMessageKey(transcriptPath, toolUseId) {
  if (typeof transcriptPath !== 'string' || transcriptPath.length === 0) return null
  if (typeof toolUseId !== 'string' || toolUseId.length === 0) return null
  let raw
  try {
    raw = readFileSync(transcriptPath, 'utf8')
  } catch {
    return null
  }
  const entries = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    try { entries.push(JSON.parse(trimmed)) } catch {
      // A partial or non-JSON line must not break a session.
    }
  }
  return findToolMessageKeyInEntries(entries, toolUseId)
}
