import { ensure } from '../lab/input.js'
import { blockers } from './inspect.js'

function outcome(row) {
  const final = row.lane === null ? '-' : row.lane
  return row.status + '@' + final
}

function span(item) {
  return '#' + item.first + '..' + item.last
}

function summary(row) {
  return [
    'JOB', row.number, row.box, row.action,
    outcome(row), row.disposition,
    'wait=' + row.wait,
    'service=' + row.service,
    'slip=' + row.receipt.state,
    'flags=' + (row.flags.join(',') || '-'),
    span(row)
  ].join(' ')
}

export function describe(report) {
  const { traffic } = report
  const lines = [
    'SHIFT ' + report.name + ' frames=' + report.frames + ' jobs=' + report.jobs.length,
    'IMAGE ' + report.image,
    'TRACE ' + report.trace
  ]
  for (const row of report.jobs) {
    lines.push(summary(row))
    for (const note of row.notes) {
      const lane = note.lane === null ? '-' : note.lane
      lines.push('  #' + note.seq + ' ' + note.method + ' ' + note.status + '@' + lane)
    }
  }
  for (const item of report.terminal) {
    const stats = traffic.lanes[item.lane]
    lines.push([
      'LANE', item.lane,
      'free=' + item.remaining,
      'boxes=' + (item.boxes.join(',') || '-'),
      'peak=' + stats.peak,
      'full_ticks=' + stats.fullTicks,
      'rollback_ticks=' + stats.rollbackTicks
    ].join(' '))
  }
  lines.push([
    'TIME',
    'end=' + traffic.end,
    'busy=' + traffic.busy,
    'idle=' + traffic.idle,
    'wait_sum=' + traffic.queue.ticks,
    'p95=' + traffic.p95
  ].join(' '))
  lines.push('RESULT ' + report.verdict + ' receipt_issues=' + report.receiptIssues.length)
  return lines.join('\n')
}

export function describeDiff(diff) {
  const lines = [
    'COMPARE ' + diff.left + ' -> ' + diff.right,
    'COMMON_UNCHANGED ' + diff.unchanged,
    'P95_DELTA ' + diff.p95Delta
  ]
  if (diff.first) {
    const { left, right } = diff.first.decision
    function marker(record) {
      if (!record) return 'none'
      return record.method + ':' + record.outcome + ':' + span(record)
    }
    lines.push('FIRST ' + diff.first.key + ' ' + marker(left) + ' -> ' + marker(right))
  }
  for (const row of diff.differences) {
    const changes = row.changes?.join(',') ?? row.kind
    lines.push('CHANGE ' + row.key + ' ' + changes)
  }
  for (const lane of diff.lanes) {
    lines.push([
      'LANE', lane.lane,
      'left=' + (lane.departed.join(',') || '-'),
      'joined=' + (lane.arrived.join(',') || '-'),
      'slot_delta=' + lane.slotTicksDelta
    ].join(' '))
  }
  return lines.join('\n')
}

function leafCost(call) {
  return {
    method: call.method,
    self: call.self,
    seq: call.last,
    lane: call.lane,
    status: call.status
  }
}

export function explain(report, number) {
  const focus = report.jobs[number - 1]
  ensure(focus, 'JOB_RANGE', { number })
  const waiting = []
  const start = focus.at
  for (const row of report.jobs) {
    if (row.number >= number) break
    if (row.end <= start) continue
    waiting.push({
      box: row.box,
      number: row.number,
      ticks: row.end - Math.max(start, row.start),
      until: row.end
    })
  }
  const accounted = waiting.reduce((sum, item) => sum + item.ticks, 0)
  ensure(accounted === focus.wait, 'WAIT_GAP', { number })
  const cost = focus.calls.map(leafCost).filter(item => item.self)
  cost.sort((a, b) => b.self - a.self || a.seq - b.seq)
  const branches = focus.attempts.map(candidate => {
    const frames = focus.calls.filter(call =>
      call.first >= candidate.first && call.last <= candidate.last)
    return {
      lane: candidate.lane,
      steps: frames.map(leafCost),
      provisional: candidate.held,
      result: candidate.status,
      owners: candidate.owners.map(id => report.jobs[id - 1].box)
    }
  })
  return {
    number,
    box: focus.box,
    outcome: outcome(focus),
    disposition: focus.disposition,
    slip: focus.receipt,
    waiting,
    cost,
    branches,
    dependencies: blockers(report, number)
  }
}
