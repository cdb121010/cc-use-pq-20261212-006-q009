import { ensure } from '../lab/input.js'
import { outcomes } from '../evidence/frames.js'

function ticket(line) {
  const parts = line.split(' ')
  if (parts.length !== 5 || !parts.every(s => /^(0|[1-9][0-9]{0,9})$/.test(s))) {
    return null
  }
  const [number, token, code, lane, tick] = parts.map(Number)
  if (!number || !token || !code || !outcomes[code]) return null
  if (lane > 2 && lane !== 255) return null
  return { number, token, status: outcomes[code], lane: lane === 255 ? null : lane, tick }
}

export class Receipts {
  #rows = new Map()
  issues = []

  constructor(text, jobs) {
    ensure(typeof text === 'string' && text.length <= 1024 * 1024, 'RECEIPT_SIZE')
    const lines = text.split('\n')
    if (lines.at(-1) === '') lines.pop()
    for (const [index, line] of lines.entries()) {
      const row = ticket(line)
      if (!row || row.number > jobs.length) {
        this.issues.push({ line: index + 1, reason: row ? 'unknown' : 'malformed' })
        continue
      }
      const entries = this.#rows.get(row.number) ?? []
      entries.push({ ...row, line: index + 1 })
      this.#rows.set(row.number, entries)
    }
  }

  match(job, exit) {
    const rows = this.#rows.get(job.number) ?? []
    if (!rows.length) return { state: 'missing', lines: [] }
    const expected = {
      token: job.token,
      status: exit.status,
      lane: exit.lane,
      tick: exit.tick
    }
    const lines = rows.map(x => x.line)
    const differences = []
    for (const record of rows) {
      for (const key of Object.keys(expected)) {
        if (expected[key] === record[key]) continue
        differences.push({
          line: record.line,
          key,
          expected: expected[key],
          printed: record[key]
        })
      }
    }
    if (differences.length) return { state: 'conflict', lines, differences }
    return { state: rows.length > 1 ? 'duplicate' : 'matched', lines }
  }
}

export function classify(job, result, receipt) {
  const reasons = result.notes.map(n => n.status)
  const path = result.attempts.map(attempt => attempt.lane)
  let disposition
  if (job.action === 'collect') {
    disposition = result.delta ? 'released' : 'no-cargo'
  } else if (result.lane !== null) {
    disposition = path.length > 1 ? 'diverted' : 'direct'
  } else if (!path.length) {
    disposition = 'screened'
  } else {
    disposition = 'stranded'
  }
  const flags = []
  if (receipt.state !== 'matched') flags.push('receipt-' + receipt.state)
  if (reasons.includes('jammed')) flags.push('rollback')
  if (reasons.includes('unreadable') && result.status !== 'unreadable') flags.push('reread')
  if (disposition === 'stranded') flags.push('no-lane')
  if (disposition === 'no-cargo') flags.push('empty-pickup')
  return { disposition, flags }
}

export function verdict(report) {
  const issues = report.receiptIssues.length
  if (issues || report.jobs.some(row => row.receipt.state !== 'matched')) return 'RECONCILE'
  if (report.jobs.some(row => ['stranded', 'screened', 'no-cargo'].includes(row.disposition))) {
    return 'EXCEPTIONS'
  }
  return 'BALANCED'
}
