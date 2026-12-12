import test from 'node:test'
import assert from 'node:assert/strict'
import { laboratory } from '../lab/launch.js'
import { inspect, blockers, boxHistory, occupancy } from '../dock/inspect.js'
import { explain } from '../dock/explain.js'
import { window } from '../evidence/timing.js'
import { send, pickup, day, input } from './shared.js'

const report = laboratory(lab => inspect(lab.capture(day())))

test('three failed gates release each temporary slot before moving on', () => {
  const jobs = [
    send('x', { lane: 2, jam: [0, 1, 2] }),
    pickup('x'),
    send('next', { lane: 2 })
  ]
  const r = laboratory(lab => inspect(lab.capture(input(jobs))))
  const [first, second, third] = r.jobs
  assert.equal(first.disposition, 'stranded')
  assert.deepEqual(first.attempts.map(a => a.lane), [2, 0, 1])
  assert.deepEqual(first.flags, ['rollback', 'no-lane'])
  assert.deepEqual(first.after, [0, 0, 0])
  assert.equal(first.delta, null)
  assert.equal(second.status, 'absent')
  assert.deepEqual(second.flags, ['empty-pickup'])
  assert.equal(third.lane, 2)
  assert.equal(r.changes.length, 1)
  assert.equal(r.verdict, 'EXCEPTIONS')
  for (const a of first.attempts) {
    const track = r.traffic.lanes[a.lane]
    assert.equal(track.rollbackTicks, 4)
    assert.equal(track.counts.jammed, 1)
    assert.equal(a.held, 4)
    assert.equal(track.peak, 1)
    const at = t => occupancy(r, t).lanes[a.lane]
    assert.deepEqual(at(a.end - a.held - 1).tentative, [])
    assert.deepEqual(at(a.end - a.held).tentative, ['x'])
    assert.deepEqual(at(a.end - 1).tentative, ['x'])
    assert.deepEqual(at(a.end).tentative, [])
    assert.deepEqual(at(a.end).loaded, [])
  }
  const event = third.delta.at
  assert.deepEqual(occupancy(r, event - 1).lanes[2].tentative, ['next'])
  assert.deepEqual(occupancy(r, event).lanes[2].loaded, ['next'])
  assert.deepEqual(occupancy(r, event).lanes[2].tentative, [])
})

test('closed wins over full, full wins over jam; only real blockers are linked', () => {
  const jobs = [
    send('one'),
    send('two'),
    send('three', { lane: 1 }),
    send('four', { blocked: [0], jam: [0, 1, 2] }),
    pickup('one'),
    send('five'),
    pickup('one')
  ]
  const r = laboratory(lab => inspect(lab.capture(input(jobs))))
  const fourth = r.jobs[3]
  assert.deepEqual(fourth.notes.map(x => x.status), ['closed', 'full', 'full'])
  assert.deepEqual(fourth.attempts.map(x => x.owners), [[], [2], [3]])
  assert.deepEqual(fourth.flags, ['no-lane'])
  const chain = blockers(r, 4)
  assert.deepEqual(chain.boxes.map(x => x.number), [1, 2, 3, 4])
  const pairs = chain.links.map(x => x.from + '/' + x.to).sort()
  assert.deepEqual(pairs, ['1/2', '2/3', '2/4', '3/4'])
  assert.deepEqual(blockers(r, 6).links, [])
  assert.equal(r.jobs[4].delta.source, 1)
  assert.equal(r.jobs[6].delta, null)
  assert.deepEqual(r.terminal[0].boxes, ['five'])
  assert.deepEqual(boxHistory(r, 'one').impacted.map(x => x.number), [2])
  assert.equal(boxHistory(r, 'four').held, 0)
  assert.equal(boxHistory(r, 'five').current, 0)
  assert.throws(() => blockers(r, 8), /JOB_RANGE/)
  assert.throws(() => boxHistory(r, 'zero'), /NO_BOX/)
})

test('weight boundaries and recovery of a blurred scan', () => {
  const jobs = [39, 40, 120, 121, 65535].map(weight => send('W' + weight, { weight }))
  jobs.push(send('blur', { scan: 'blur' }))
  jobs.push(send('blurHeavy', { scan: 'blur', weight: 121 }))
  jobs.push(send('badHeavy', { scan: 'bad', weight: 121 }))
  const plan = input(jobs, [10, 1, 1])
  const r = laboratory(lab => inspect(lab.capture(plan)))
  const costs = r.jobs.map(j => j.calls.find(c => c.method === 'gate')?.self)
  assert.deepEqual(costs.slice(0, 3), [3, 4, 6])
  assert.equal(costs[3], undefined)
  assert.equal(costs[4], undefined)
  assert.equal(r.jobs[5].service, r.jobs[0].service + 2)
  assert.deepEqual(r.jobs[5].flags, ['reread'])
  assert.equal(r.jobs[6].status, 'oversize')
  assert.equal(r.jobs[7].status, 'unreadable')
  assert.deepEqual(r.jobs[7].flags, [])
  assert.equal(r.traffic.byRoute.screened, 4)
  assert.equal(r.traffic.flags.reread, 2)
  assert.equal(r.traffic.byStatus.oversize, 3)
  assert.equal(r.terminal[0].remaining, 6)
})

test('why uses actual attempts and apportions only the interval spent waiting', () => {
  const why = explain(report, 4)
  assert.equal(why.box, 'D04')
  assert.equal(why.outcome, 'loaded@2')
  assert.deepEqual(why.branches[0].owners, ['B02', 'C03'])
  assert.equal(why.branches[0].provisional, 0)
  assert.equal(why.branches[0].steps.length, 1)
  assert.equal(why.branches[1].provisional, 4)
  assert.deepEqual(why.waiting.map(x => x.number), [2, 3])
  for (const job of report.jobs) {
    const info = explain(report, job.number)
    const elapsed = info.waiting.reduce((n, x) => n + x.ticks, 0)
    const work = info.cost.reduce((n, x) => n + x.self, 0)
    assert.equal(elapsed, job.start - job.at)
    assert.equal(work, job.end - job.start)
    assert.ok(info.cost.every((x, i, a) => !i || x.self <= a[i-1].self))
    assert.deepEqual(info.slip, job.receipt)
  }
  assert.throws(() => explain(report, 0), /JOB_RANGE/)
  const hist = boxHistory(report, 'A01')
  assert.equal(hist.since, 7)
  assert.equal(hist.until, 42)
  assert.equal(hist.held, 35)
  assert.equal(hist.current, null)
  assert.deepEqual(occupancy(report, 41).lanes[0].loaded, ['A01'])
  assert.deepEqual(occupancy(report, 42).lanes[0].loaded, [])
})

test('tick-by-tick reconstruction agrees with integrated slot and queue costs', () => {
  const { end, lanes, queue, p95 } = report.traffic
  assert.equal(end, 84)
  assert.equal(p95, 26)
  const area = [0, 0, 0]
  let waits = 0
  let busy = 0
  for (let t = 0; t < end; t++) {
    const view = occupancy(report, t)
    const w = window(report, t, t + 1)
    assert.equal(w.service, Number(view.running !== null))
    assert.equal(w.intervals.length, w.service)
    assert.deepEqual(w.queued.map(q => q.number), view.pending)
    busy += w.service
    waits += view.pending.length
    for (const lane of view.lanes) {
      const n = lane.loaded.length + lane.tentative.length
      assert.ok(n <= lane.capacity)
      area[lane.lane] += n
      assert.equal(w.lanes[lane.lane].full, Number(n === lane.capacity))
    }
  }
  assert.deepEqual(area, lanes.map(l => l.slotTicks))
  assert.equal(busy, 59)
  assert.equal(waits, 29)
  assert.equal(queue.ticks, waits)
  assert.equal(window(report, 0, end).idle, 25)
  assert.equal(window(report, 0, 8).slips.length, 0)
  assert.equal(window(report, 8, 9).slips[0].number, 1)
  assert.equal(occupancy(report, end).running, null)
  assert.throws(() => occupancy(report, end + 1), /TICK_RANGE/)
  assert.throws(() => window(report, 1, 1), /WINDOW/)
  assert.throws(() => window(report, -1, 1), /WINDOW/)
  assert.throws(() => window(report, 1, end + 1), /WINDOW/)
})

test('long interleaved shift agrees with a separate physical-bin model', () => {
  const capacity = [5, 3, 4]
  const slots = capacity.map(() => new Set())
  const jobs = []
  const expected = []
  let seed = 27
  function random(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed >>> 8) % n
  }
  for (let i = 0; i < 4096; ++i) {
    const at = i * 7
    const present = slots.flatMap(s => [...s])
    if (present.length && random(10) < 4) {
      const box = present[random(present.length)]
      jobs.push(pickup(box, at))
      const lane = slots.findIndex(s => s.has(box))
      slots[lane].delete(box)
      expected.push(lane)
      continue
    }
    const box = 'X' + i
    const lane = random(3)
    const blocked = random(2) ? [random(3)] : []
    const jam = random(2) ? [random(3)] : []
    jobs.push(send(box, { at, lane, blocked, jam }))
    const order = [lane, (lane + 1) % 3, (lane + 2) % 3]
    const dest = order.find(k =>
      slots[k].size < capacity[k] && !jam.includes(k) && !blocked.includes(k))
    if (dest !== undefined) slots[dest].add(box)
    expected.push(dest ?? null)
  }
  const r = laboratory(lab => inspect(lab.capture(input(jobs, capacity)), 73))
  assert.deepEqual(r.jobs.map(j => j.lane), expected)
  assert.deepEqual(r.terminal.map(s => s.boxes), slots.map(s => [...s]))
  assert.equal(r.jobs.length, 4096)
  assert.equal(r.jobs.at(-1).last, r.frames)
})
