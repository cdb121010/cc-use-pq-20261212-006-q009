import { ensure } from '../lab/input.js'

function same(values, observed, seq) {
  ensure(values.every((n, i) => observed[i] === n), 'STOCK_MISMATCH',
    { seq, expected: values, observed })
}

function reason(call) {
  return {
    seq: call.exit.seq,
    method: call.entry.method,
    lane: call.exit.lane,
    status: call.exit.status
  }
}

function child(call, method) {
  ensure(call && call.entry.method === method, 'PROTOCOL', {
    expected: method, found: call?.entry.method, seq: call?.entry.seq
  })
  return call
}

function expect(call, status, lane) {
  const exit = call.exit
  ensure(exit.status === status && exit.lane === lane, 'OUTCOME', {
    seq: exit.seq, status, lane, actual: exit.status, observed: exit.lane
  })
}

function transition(call, counts, change = 0, lane = null) {
  same(counts, call.entry.used, call.entry.seq)
  if (change) counts[lane] += change
  same(counts, call.exit.used, call.exit.seq)
}

function scan(job, identify, counts, notes) {
  const reads = identify.children
  const expectedReads = job.scan === 0 ? 1 : 2
  ensure(reads.length === expectedReads, 'SCAN_COUNT', { job: job.number })
  for (const [index, item] of reads.entries()) {
    child(item, 'light')
    transition(item, counts)
    const fail = job.scan === 2 || (job.scan === 1 && !index)
    expect(item, fail ? 'unreadable' : 'ready', null)
    if (fail) notes.push(reason(item))
  }
  transition(identify, counts)
  let status = 'ready'
  if (job.scan === 2) status = 'unreadable'
  else if (job.weight > 120) status = 'oversize'
  expect(identify, status, null)
  if (status === 'oversize') notes.push(reason(identify))
  return status
}

class Allocation {
  constructor(job, root, stock) {
    this.job = job
    this.root = root
    this.stock = stock
    this.before = stock.counts()
    this.counts = this.before.slice()
    this.notes = []
    this.attempts = []
    this.delta = null
    this.status = 'ready'
    this.lane = null
  }

  collect() {
    const call = child(this.root.children[0], 'collect')
    ensure(this.root.children.length === 1, 'EXTRA_CALLS')
    const owner = this.stock.owners.get(this.job.box)
    if (!owner) {
      this.status = 'absent'
      this.notes.push(reason(call))
      transition(call, this.counts)
    } else {
      this.lane = owner.lane
      this.status = 'cleared'
      transition(call, this.counts, -1, owner.lane)
      this.delta = {
        kind: 'release',
        lane: owner.lane,
        at: call.exit.tick,
        seq: call.exit.seq,
        source: owner.number,
        since: owner.at
      }
    }
    expect(call, this.status, this.lane)
  }

  reserve(call, lane) {
    ensure(call.entry.lane === lane, 'LANE_ORDER', { seq: call.entry.seq, lane })
    const closed = (this.job.blocked & (1 << lane)) !== 0
    const full = this.counts[lane] === this.stock.capacity[lane]
    this.status = closed ? 'closed' : full ? 'full' : 'ready'
    expect(call, this.status, lane)
    const ok = this.status === 'ready'
    transition(call, this.counts, ok ? 1 : 0, lane)
    const attempt = {
      lane,
      first: call.entry.seq,
      last: call.exit.seq,
      start: call.entry.tick,
      end: call.exit.tick,
      status: this.status,
      owners: [],
      held: 0
    }
    if (this.status === 'full') {
      for (const id of this.stock.lanes[lane]) {
        attempt.owners.push(this.stock.owners.get(id).number)
      }
    }
    if (!ok) this.notes.push(reason(call))
    this.attempts.push(attempt)
    return ok
  }

  gate(call, lane) {
    const attempt = this.attempts.at(-1)
    this.status = (this.job.jam & (1 << lane)) ? 'jammed' : 'loaded'
    ensure(call.entry.lane === lane && call.entry.status === 'ready', 'GATE_START')
    transition(call, this.counts)
    expect(call, this.status, lane)
    attempt.status = this.status
    attempt.last = call.exit.seq
    attempt.end = call.exit.tick
    attempt.held = call.exit.tick - call.entry.tick
    if (this.status === 'jammed') {
      this.notes.push(reason(call))
      return false
    }
    this.lane = lane
    this.delta = {
      kind: 'load', lane, at: call.exit.tick, seq: call.exit.seq
    }
    return true
  }

  unwind(call, lane) {
    ensure(call.entry.lane === lane && call.entry.status === 'jammed', 'UNWIND_START')
    transition(call, this.counts, -1, lane)
    expect(call, 'jammed', lane)
    const attempt = this.attempts.at(-1)
    attempt.last = call.exit.seq
    attempt.held += call.duration
    attempt.end = call.exit.tick
  }

  send() {
    const [read, route] = this.root.children
    this.status = scan(this.job, child(read, 'identify'), this.counts, this.notes)
    if (this.status !== 'ready') {
      ensure(this.root.children.length === 1, 'ROUTED_REJECT')
      return
    }
    child(route, 'divert')
    ensure(this.root.children.length === 2, 'EXTRA_CALLS')
    same(this.counts, route.entry.used, route.entry.seq)
    let next = 0
    for (let offset = 0; offset < 3; offset++) {
      const lane = (this.job.lane + offset) % 3
      const reserve = child(route.children[next++], 'reserve')
      if (!this.reserve(reserve, lane)) continue
      const pass = child(route.children[next++], 'gate')
      if (this.gate(pass, lane)) break
      this.unwind(child(route.children[next++], 'unwind'), lane)
    }
    ensure(next === route.children.length, 'EXTRA_ATTEMPT')
    same(this.counts, route.exit.used, route.exit.seq)
    expect(route, this.status, this.lane)
  }

  audit() {
    same(this.counts, this.root.entry.used, this.root.entry.seq)
    ensure(this.root.entry.lane === null && this.root.entry.status === 'ready', 'STALE_JOB')
    if (this.job.action === 'collect') this.collect()
    else this.send()
    same(this.counts, this.root.exit.used, this.root.exit.seq)
    expect(this.root, this.status, this.lane)
    return {
      status: this.status,
      lane: this.lane,
      before: this.before,
      after: this.counts,
      delta: this.delta,
      attempts: this.attempts,
      notes: this.notes
    }
  }
}

export class Stock {
  constructor(capacity) {
    this.capacity = capacity.slice()
    this.lanes = capacity.map(() => new Set())
    this.owners = new Map()
    this.changes = []
  }

  counts() {
    return this.lanes.map(items => items.size)
  }

  audit(job, root) {
    const transaction = new Allocation(job, root, this)
    const result = transaction.audit()
    const delta = result.delta
    if (!delta) return result
    const { lane } = delta
    if (delta.kind === 'load') {
      ensure(!this.owners.has(job.box), 'ALREADY_LOADED')
      this.owners.set(job.box, { number: job.number, lane, at: delta.at })
      this.lanes[lane].add(job.box)
    } else {
      this.owners.delete(job.box)
      this.lanes[lane].delete(job.box)
    }
    this.changes.push({ ...delta, number: job.number, box: job.box })
    return result
  }

  snapshot() {
    return this.lanes.map((members, lane) => ({
      lane,
      capacity: this.capacity[lane],
      remaining: this.capacity[lane] - members.size,
      boxes: Array.from(members)
    }))
  }
}
