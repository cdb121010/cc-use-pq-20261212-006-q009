import { ensure, plan } from '../lab/input.js'
import { Image, hash } from '../evidence/image.js'
import { Decoder } from '../evidence/frames.js'
import { Calls, outline } from '../evidence/calls.js'
import { Stock } from './stock.js'
import { Receipts, classify, verdict } from './verdict.js'
import { validateCost } from '../evidence/timing.js'
import { traffic } from './traffic.js'

function summarize(job, root, stock, receipts) {
  const { entry, exit } = root
  const execution = validateCost(root)
  const receipt = receipts.match(job, exit)
  const inventory = stock.audit(job, root)
  return {
    number: job.number,
    box: job.box,
    action: job.action,
    requested: job.action === 'send' ? job.lane : null,
    at: job.at,
    start: entry.tick,
    end: exit.tick,
    wait: entry.tick - job.at,
    service: root.duration,
    first: entry.seq,
    last: exit.seq,
    receipt,
    ...inventory,
    ...classify(job, inventory, receipt),
    execution,
    calls: outline(root)
  }
}

export function inspect(bundle, blockSize = 4096) {
  const schedule = plan(bundle.raw)
  const image = new Image(bundle.image)
  const decoder = new Decoder(image)
  const calls = new Calls(schedule)
  const stock = new Stock(schedule.capacity)
  const receipts = new Receipts(bundle.receipts, schedule.jobs)
  const rows = []
  const bytes = bundle.bytes
  ensure(Buffer.isBuffer(bytes) && bytes.length <= 16 * 1024 * 1024, 'TRACE_SIZE')
  ensure(Number.isSafeInteger(blockSize) && blockSize > 0, 'BLOCK_SIZE')
  function consume(event) {
    const root = calls.accept(event)
    if (!root) return
    const item = schedule.jobs[rows.length]
    rows.push(summarize(item, root, stock, receipts))
  }
  for (let start = 0; start < bytes.length; start += blockSize) {
    decoder.push(bytes.subarray(start, start + blockSize), consume)
  }
  const frames = decoder.finish()
  calls.finish()
  const report = {
    name: schedule.name,
    frames,
    image: bundle.image.sha256,
    source: bundle.image.source,
    trace: hash(bytes),
    jobs: rows,
    receiptIssues: receipts.issues,
    changes: stock.changes,
    terminal: stock.snapshot(),
    traffic: traffic(rows, schedule.capacity)
  }
  report.verdict = verdict(report)
  return report
}

export function boxHistory(report, box) {
  const jobs = report.jobs.filter(row => row.box === box)
  ensure(jobs.length > 0, 'NO_BOX', { box })
  const owner = report.terminal.find(slot => slot.boxes.includes(box))
  const delivered = jobs.find(row => row.status === 'loaded')
  const release = jobs.find(row => row.status === 'cleared')
  const since = delivered?.delta.at ?? null
  const until = release?.delta.at ?? null
  const held = since === null ? 0 : (until ?? report.traffic.end) - since
  const impacted = []
  for (const row of report.jobs) {
    for (const attempt of row.attempts) {
      if (!delivered || !attempt.owners.includes(delivered.number)) continue
      impacted.push({ number: row.number, box: row.box, seq: attempt.first, lane: attempt.lane })
    }
  }
  return {
    box,
    jobs,
    current: owner?.lane ?? null,
    since,
    until,
    held,
    impacted
  }
}

export function occupancy(report, tick) {
  ensure(Number.isSafeInteger(tick) && tick >= 0 && tick <= report.traffic.end,
    'TICK_RANGE', { tick })
  const lanes = report.terminal.map(({ lane, capacity }) => ({
    lane, capacity, loaded: [], tentative: []
  }))
  for (const row of report.jobs) {
    if (row.start > tick) break
    if (row.delta && row.delta.at <= tick) {
      const slot = lanes[row.delta.lane]
      if (row.delta.kind === 'load') slot.loaded.push(row.box)
      else slot.loaded = slot.loaded.filter(id => id !== row.box)
    }
    for (const attempt of row.attempts) {
      if (attempt.held === 0) continue
      if (attempt.end - attempt.held <= tick && tick < attempt.end) {
        lanes[attempt.lane].tentative.push(row.box)
      }
    }
  }
  const current = report.jobs.find(row => row.start <= tick && tick < row.end)
  const pending = report.jobs.filter(row => row.at <= tick && row.start > tick)
  return {
    tick,
    lanes,
    pending: pending.map(row => row.number),
    running: current?.number ?? null
  }
}

// Follow only observed resource dependencies. A full lane proves occupancy,
// but removing any one owner is not necessarily sufficient to fix a later job.
export function blockers(report, number) {
  ensure(Number.isInteger(number) && report.jobs[number - 1], 'JOB_RANGE')
  const seen = new Set()
  const links = []
  const pending = [number]
  while (pending.length) {
    const next = pending.pop()
    if (seen.has(next)) continue
    seen.add(next)
    const row = report.jobs[next - 1]
    for (const attempt of row.attempts) {
      for (const source of attempt.owners) {
        ensure(source < next, 'DEPENDENCY_ORDER')
        links.push({ from: source, to: next, lane: attempt.lane, seq: attempt.first })
        pending.push(source)
      }
    }
  }
  const members = Array.from(seen).sort((a, b) => a - b)
  return {
    number,
    links,
    boxes: members.map(id => ({ number: id, box: report.jobs[id - 1].box }))
  }
}
