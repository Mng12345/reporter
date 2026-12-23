#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourcePath = path.join(root, 'shared', 'reporter-core.mjs')
const targets = [
  path.join(root, 'dsh-plugin', 'reporter-core.mjs'),
  path.join(root, 'zcode-plugin', 'lib', 'reporter-core.mjs'),
]
const check = process.argv.includes('--check')
const source = await readFile(sourcePath)
let drifted = 0

for (const target of targets) {
  const rel = path.relative(root, target).replaceAll('\\', '/')
  if (check) {
    let current
    try {
      current = await readFile(target)
    } catch {
      console.error(`missing generated shared module: ${rel}`)
      drifted += 1
      continue
    }
    if (!current.equals(source)) {
      console.error(`generated shared module is stale: ${rel}`)
      drifted += 1
    }
  } else {
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, source)
    console.log(`synced ${rel}`)
  }
}

if (check) {
  if (drifted > 0) process.exitCode = 1
  else console.log('shared reporter core is in sync')
}
