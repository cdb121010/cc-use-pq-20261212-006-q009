import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readPlan } from '../lab/input.js'
import { checksum, WIDTH } from '../evidence/frames.js'

export function input(jobs, capacity = [1, 1, 1]) {
  return { name: 'test', capacity, jobs }
}

export function send(box, options = {}) {
  return { box, at: 0, lane: 0, weight: 25, ...options }
}

export function pickup(box, at = 0) {
  return { box, at, action: 'collect' }
}

export function day() {
  return readPlan('samples/day.json')
}

export function alter(bundle, index, change) {
  const bytes = Buffer.from(bundle.bytes)
  const row = bytes.subarray(index * WIDTH, (index + 1) * WIDTH)
  change(row)
  row.writeUInt32LE(checksum(row.subarray(0, 44)), 44)
  return { ...bundle, bytes }
}

export function scratch(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'quay-test-'))
  try {
    return fn(join(dir, 'study'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
