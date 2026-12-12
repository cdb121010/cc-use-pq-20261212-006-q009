import { ensure } from '../lab/input.js'

const parent = {
  operate: 'main',
  collect: 'operate',
  identify: 'operate',
  divert: 'operate',
  light: 'identify',
  reserve: 'divert',
  gate: 'divert',
  unwind: 'divert'
}

function close(call, exit) {
  const from = call.entry
  ensure(from.method === exit.method && from.caller === exit.caller &&
    from.site === exit.site, 'UNPAIRED', { first: from.seq, last: exit.seq })
  call.exit = exit
  call.duration = exit.tick - from.tick
  call.exclusive = call.duration
  for (const nested of call.children) {
    call.exclusive -= nested.duration
  }
  ensure(call.exclusive >= 0, 'OVERLAP', { seq: exit.seq })
}

export function* flatten(root) {
  yield root
  for (const child of root.children) yield* flatten(child)
}

export function outline(root) {
  const list = []
  for (const call of flatten(root)) {
    const { entry, exit } = call
    list.push({
      method: entry.method,
      parent: entry.caller,
      site: entry.site,
      pc: entry.pc,
      depth: call.depth,
      first: entry.seq,
      last: exit.seq,
      start: entry.tick,
      end: exit.tick,
      self: call.exclusive,
      lane: exit.lane,
      status: exit.status,
      before: entry.used,
      after: exit.used
    })
  }
  return list
}

export class Calls {
  #stack = []
  #count = 0
  #previous = 0
  constructor(schedule) {
    this.schedule = schedule
  }

  accept(event) {
    const ctx = { seq: event.seq, job: event.job }
    const job = this.schedule.jobs[this.#count]
    ensure(job && event.job === job.number, 'JOB_ORDER', ctx)
    ensure(job.token === event.token && job.weight === event.weight &&
      job.action === event.action, 'JOB_MISMATCH', ctx)
    ensure(event.caller === parent[event.method], 'CALL_SITE', ctx)
    if (event.enter) {
      const outer = this.#stack.at(-1)
      if (!outer) {
        ensure(event.method === 'operate', 'ROOT', ctx)
        const expected = Math.max(job.at, this.#previous)
        ensure(event.tick === expected, 'DISPATCH_TIME', { ...ctx, expected })
      } else {
        ensure(outer.entry.method === event.caller, 'STACK_PARENT', ctx)
      }
      ensure(this.#stack.length < 4, 'STACK_LIMIT', ctx)
      const call = {
        entry: event,
        depth: this.#stack.length,
        children: []
      }
      if (outer) outer.children.push(call)
      this.#stack.push(call)
      return null
    }
    const call = this.#stack.pop()
    ensure(call, 'ORPHAN_EXIT', ctx)
    close(call, event)
    if (this.#stack.length) return null
    this.#previous = event.tick
    this.#count++
    return call
  }

  finish() {
    ensure(!this.#stack.length, 'UNCLOSED', {
      entries: this.#stack.map(item => item.entry.seq)
    })
    ensure(this.#count === this.schedule.jobs.length, 'MISSING_JOBS', {
      expected: this.schedule.jobs.length, observed: this.#count
    })
  }
}

export function locate(rows, sequence) {
  let low = 0
  let high = rows.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (rows[mid].last < sequence) low = mid + 1
    else high = mid
  }
  const row = rows[low]
  if (!row || row.first > sequence) return null
  const path = row.calls.filter(c => c.first <= sequence && c.last >= sequence)
  return {
    number: row.number,
    box: row.box,
    sequence,
    byte: (sequence - 1) * 48,
    path,
    edge: path.at(-1).first === sequence ? 'enter' : 'exit'
  }
}
