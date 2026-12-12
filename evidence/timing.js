import { ensure } from '../lab/input.js'

// The lab clock measures controller work units. A parent interval includes
// all its children; only the uncovered ticks are charged to the parent.
function phases(call, cursor, output) {
  const { entry, exit } = call
  ensure(entry.tick === cursor, 'CLOCK_ENTRY', { seq: entry.seq, cursor })
  let time = cursor
  for (const nested of call.children) {
    time = phases(nested, time, output)
  }
  const work = exit.tick - time
  let expected
  switch (entry.method) {
    case 'operate':
    case 'reserve':
    case 'unwind':
      expected = 1
      break
    case 'divert':
      expected = 0
      break
    case 'light':
    case 'collect':
      expected = 2
      break
    case 'gate':
      expected = 3 + Math.floor(entry.weight / 40)
      break
    case 'identify':
      expected = exit.status === 'unreadable' ? 0 : 1
      break
    default:
      throw new Error('unrecognized stage')
  }
  ensure(work === expected && work === call.exclusive, 'CLOCK_COST',
    { seq: exit.seq, work, expected })
  if (work > 0) {
    output.push({
      start: time,
      end: exit.tick,
      method: entry.method,
      seq: exit.seq,
      lane: exit.lane
    })
  }
  return exit.tick
}

export function validateCost(call) {
  const parts = []
  phases(call, call.entry.tick, parts)
  return parts
}

function overlap(a, b, start, end) {
  return Math.max(0, Math.min(b, end) - Math.max(a, start))
}

export function window(report, start, end) {
  ensure(Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
    0 <= start && start < end && end <= report.traffic.end, 'WINDOW')
  const intervals = []
  const cost = {}
  const queued = []
  const slips = []
  let service = 0
  for (const row of report.jobs) {
    if (row.at >= end) break
    const waiting = overlap(row.at, row.start, start, end)
    if (waiting) queued.push({ number: row.number, box: row.box, waiting })
    for (const span of row.execution) {
      const ticks = overlap(span.start, span.end, start, end)
      if (!ticks) continue
      intervals.push({
        number: row.number,
        box: row.box,
        method: span.method,
        from: Math.max(span.start, start),
        to: Math.min(span.end, end),
        seq: span.seq
      })
      cost[span.method] = (cost[span.method] ?? 0) + ticks
      service += ticks
    }
    if (row.end >= start && row.end < end) {
      slips.push({ number: row.number, status: row.receipt.state })
    }
  }
  const lanes = report.traffic.lanes.map(lane => {
    const observed = lane.intervals.filter(part => part.start < end && start < part.end)
    const full = observed.reduce((sum, part) =>
      sum + overlap(part.start, part.end, start, end), 0)
    return { lane: lane.lane, full, first: observed[0]?.first ?? null }
  })
  return {
    start,
    end,
    intervals,
    service,
    idle: end - start - service,
    cost,
    queued,
    slips,
    lanes
  }
}
