import { ensure } from '../lab/input.js'
import { blockers } from './inspect.js'

function keyed(jobs) {
  const byKey = new Map()
  const counts = new Map()
  for (const row of jobs) {
    const group = row.action + ':' + row.box
    const occurrence = (counts.get(group) ?? 0) + 1
    counts.set(group, occurrence)
    byKey.set(group + ':' + occurrence, row)
  }
  return byKey
}

function compact(call) {
  if (!call) return null
  return {
    first: call.first,
    last: call.last,
    method: call.method,
    outcome: call.status,
    lane: call.lane,
    self: call.self
  }
}

function firstDecision(left, right) {
  // Compare actual leaf completions. A changed ancestor return is often
  // observed after the leaf responsible for the split.
  const leaves = row => row.calls.filter(call => call.last === call.first + 1)
  const a = leaves(left)
  const b = leaves(right)
  const n = Math.max(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const x = a[i]
    const y = b[i]
    if (!x || !y || x.method !== y.method || x.status !== y.status || x.lane !== y.lane) {
      return { index: i, left: compact(x), right: compact(y) }
    }
  }
  if (left.status !== right.status) {
    return { index: n, left: compact(left.calls[0]), right: compact(right.calls[0]) }
  }
  return null
}

function signature(row) {
  return row.calls.map(c => [c.method, c.self])
}

function difference(left, right) {
  if (!left || !right) return { kind: !left ? 'added' : 'removed' }
  const decision = firstDecision(left, right)
  const changes = []
  if (decision) changes.push('path')
  if (left.status !== right.status || left.lane !== right.lane) changes.push('outcome')
  if (left.receipt.state !== right.receipt.state) changes.push('receipt')
  if (left.wait !== right.wait) changes.push('queue')
  if (left.at !== right.at) changes.push('arrival')
  if (JSON.stringify(signature(left)) !== JSON.stringify(signature(right))) {
    changes.push('service')
  }
  if (left.after.some((v, i) => v !== right.after[i])) changes.push('balance')
  if (!changes.length) return null
  return {
    kind: 'modified',
    changes,
    decision,
    serviceDelta: right.service - left.service,
    waitDelta: right.wait - left.wait,
    endDelta: right.end - left.end
  }
}

export function compare(left, right) {
  ensure(left.image === right.image && left.source === right.source, 'BUILD_MISMATCH')
  const a = keyed(left.jobs)
  const b = keyed(right.jobs)
  const keys = new Set([...a.keys(), ...b.keys()])
  let first = null
  const differences = []
  let unchanged = 0
  for (const key of keys) {
    const x = a.get(key)
    const y = b.get(key)
    const delta = difference(x, y)
    if (!delta) {
      unchanged++
      continue
    }
    const record = {
      key,
      left: x?.number ?? null,
      right: y?.number ?? null,
      ...delta
    }
    differences.push(record)
    if (!first && delta.decision) {
      first = {
        ...record,
        causes: {
          left: blockers(left, x.number),
          right: blockers(right, y.number)
        }
      }
    }
  }
  const lanes = left.terminal.map((a, i) => {
    const b = right.terminal[i]
    const old = new Set(a.boxes)
    const now = new Set(b.boxes)
    return {
      lane: i,
      departed: a.boxes.filter(x => !now.has(x)),
      arrived: b.boxes.filter(x => !old.has(x)),
      slotTicksDelta: right.traffic.lanes[i].slotTicks - left.traffic.lanes[i].slotTicks
    }
  })
  return {
    left: left.name,
    right: right.name,
    unchanged,
    first,
    differences,
    lanes,
    p95Delta: right.traffic.p95 - left.traffic.p95,
    verdicts: [left.verdict, right.verdict]
  }
}
