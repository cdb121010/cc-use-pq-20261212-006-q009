import { ensure } from '../lab/input.js'

function tally(counts, name, amount = 1) {
  counts[name] = (counts[name] ?? 0) + amount
}

function quantile(values, fraction) {
  if (!values.length) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  return sorted[Math.ceil(sorted.length * fraction) - 1]
}

function methodTable(jobs) {
  const groups = new Map()
  for (const row of jobs) {
    for (const call of row.calls) {
      let group = groups.get(call.method)
      if (!group) {
        group = { method: call.method, calls: 0, inclusive: 0, self: 0, longest: 0, at: 0 }
        groups.set(call.method, group)
      }
      group.calls++
      group.inclusive += call.end - call.start
      group.self += call.self
      if (call.self > group.longest || !group.at) {
        group.longest = call.self
        group.at = call.first
      }
    }
  }
  return Array.from(groups.values()).sort((a, b) => b.self - a.self ||
    a.method.localeCompare(b.method))
}

function laneTraffic(jobs, lane, capacity, end) {
  let occupied = 0
  let cursor = 0
  let fullStart = null
  let fullTicks = 0
  let area = 0
  const intervals = []
  const counts = { loaded: 0, closed: 0, jammed: 0, full: 0 }
  let rollbackTicks = 0
  let released = 0
  let peak = 0

  function update(tick, delta, seq) {
    ensure(tick >= cursor, 'LANE_CLOCK', { lane, seq })
    area += occupied * (tick - cursor)
    cursor = tick
    occupied += delta
    ensure(occupied >= 0 && occupied <= capacity, 'LANE_BOUNDS', { lane, seq })
    peak = Math.max(peak, occupied)
    if (occupied === capacity && fullStart === null) {
      fullStart = { tick, seq }
    } else if (occupied < capacity && fullStart !== null) {
      fullTicks += tick - fullStart.tick
      intervals.push({ start: fullStart.tick, end: tick, first: fullStart.seq, last: seq })
      fullStart = null
    }
  }

  for (const row of jobs) {
    for (const attempt of row.attempts) {
      if (attempt.lane !== lane) continue
      tally(counts, attempt.status)
      if (attempt.status !== 'loaded' && attempt.status !== 'jammed') continue
      const frame = row.calls.find(c => c.first === attempt.first)
      update(frame.end, 1, frame.last)
      if (attempt.status === 'jammed') {
        rollbackTicks += attempt.held
        update(attempt.end, -1, attempt.last)
      }
    }
    if (row.delta?.kind === 'release' && row.lane === lane) {
      released++
      update(row.delta.at, -1, row.delta.seq)
    }
    ensure(occupied === row.after[lane], 'LANE_END', { lane, number: row.number })
  }
  area += occupied * (end - cursor)
  if (fullStart !== null) {
    fullTicks += end - fullStart.tick
    intervals.push({ start: fullStart.tick, end, first: fullStart.seq, last: null })
  }
  return {
    lane,
    counts,
    released,
    peak,
    occupied,
    slotTicks: area,
    utilization: area / (capacity * end),
    rollbackTicks,
    fullTicks,
    intervals
  }
}

function queue(jobs) {
  const events = new Map()
  for (const job of jobs) {
    events.set(job.at, (events.get(job.at) ?? 0) + 1)
    events.set(job.start, (events.get(job.start) ?? 0) - 1)
  }
  let depth = 0
  let peak = 0
  let at = null
  let cursor = 0
  let area = 0
  for (const [time, delta] of Array.from(events).sort((a, b) => a[0] - b[0])) {
    area += depth * (time - cursor)
    cursor = time
    depth += delta
    if (depth > peak) {
      peak = depth
      at = time
    }
  }
  const waits = jobs.map(job => job.wait)
  ensure(waits.reduce((v, w) => v + w, 0) === area && depth === 0, 'QUEUE_ACCOUNTING')
  return { peak, at, ticks: area, median: quantile(waits, 0.5), p95: quantile(waits, 0.95) }
}

export function traffic(jobs, capacity) {
  const end = jobs.at(-1).end
  const methods = methodTable(jobs)
  const busy = jobs.reduce((sum, job) => sum + job.service, 0)
  const byRoute = {}
  const byStatus = {}
  const flags = {}
  const durations = []
  for (const row of jobs) {
    tally(byRoute, row.disposition)
    tally(byStatus, row.status)
    durations.push(row.end - row.at)
    for (const flag of row.flags) tally(flags, flag)
  }
  ensure(methods.reduce((sum, m) => sum + m.self, 0) === busy, 'CPU_ACCOUNTING')
  return {
    end,
    busy,
    idle: end - busy,
    median: quantile(durations, 0.5),
    p95: quantile(durations, 0.95),
    byRoute,
    byStatus,
    flags,
    methods,
    queue: queue(jobs),
    lanes: capacity.map((slots, i) => laneTraffic(jobs, i, slots, end))
  }
}
