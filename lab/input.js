import { readFileSync, statSync } from 'node:fs'

export class EvidenceError extends Error {
  constructor(code, context = {}) {
    super(code + ' ' + JSON.stringify(context))
    this.name = 'EvidenceError'
    this.code = code
    this.context = context
  }
}

export function ensure(condition, code, context) {
  if (!condition) throw new EvidenceError(code, context)
}

export function fields(value, allowed, where) {
  ensure(value && typeof value === 'object' && !Array.isArray(value), 'OBJECT', { where })
  for (const key of Object.keys(value)) {
    ensure(allowed.includes(key), 'UNKNOWN_FIELD', { where, key })
  }
}

export function integer(value, min, max, where) {
  ensure(Number.isSafeInteger(value) && value >= min && value <= max,
    'INTEGER', { where, min, max })
  return value
}

function label(value, where) {
  ensure(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(value),
    'LABEL', { where })
  return value
}

function mask(list, where) {
  if (list === undefined) return 0
  ensure(Array.isArray(list), 'LANES', { where })
  let result = 0
  for (const lane of list) {
    const bit = 1 << integer(lane, 0, 2, where)
    ensure((bit & result) === 0, 'REPEATED_LANE', { where, lane })
    result |= bit
  }
  return result
}

function command(row, number, known) {
  const where = 'jobs[' + (number - 1) + ']'
  fields(row, ['box', 'at', 'action', 'lane', 'weight', 'scan', 'blocked', 'jam'], where)
  const box = label(row.box, where + '.box')
  const at = integer(row.at, 0, 1000000000, where + '.at')
  const action = row.action === undefined ? 'send' : row.action
  ensure(['send', 'collect'].includes(action), 'ACTION', { where })
  if (action === 'collect') {
    fields(row, ['box', 'at', 'action'], where)
    ensure(known.has(box), 'UNKNOWN_BOX', { where, box })
    return {
      number, box, at, action, token: known.get(box),
      lane: 0, weight: 0, scan: 0, blocked: 0, jam: 0
    }
  }
  ensure(!known.has(box), 'DUPLICATE_BOX', { where, box })
  const token = known.size + 1
  known.set(box, token)
  const scan = ['ok', 'blur', 'bad'].indexOf(row.scan === undefined ? 'ok' : row.scan)
  ensure(scan !== -1, 'SCAN', { where })
  return {
    number, box, at, action, token,
    lane: integer(row.lane, 0, 2, where + '.lane'),
    weight: integer(row.weight, 1, 65535, where + '.weight'),
    scan,
    blocked: mask(row.blocked, where + '.blocked'),
    jam: mask(row.jam, where + '.jam')
  }
}

export function plan(raw) {
  fields(raw, ['name', 'capacity', 'jobs'], 'plan')
  const name = label(raw.name, 'name')
  ensure(Array.isArray(raw.capacity) && raw.capacity.length === 3, 'CAPACITY')
  const capacity = Array.from(raw.capacity, (c, i) => integer(c, 1, 255, 'capacity.' + i))
  ensure(Array.isArray(raw.jobs) && raw.jobs.length && raw.jobs.length <= 4096, 'JOB_COUNT')
  const known = new Map()
  let last = 0
  const jobs = Array.from(raw.jobs, (row, i) => {
    const job = command(row, i + 1, known)
    ensure(job.at >= last, 'TIME_ORDER', { number: i + 1 })
    last = job.at
    return job
  })
  return { name, capacity, jobs }
}

export function wire(schedule) {
  const lines = [schedule.capacity.join(' ')]
  for (const j of schedule.jobs) {
    lines.push([
      j.at, j.token, Number(j.action === 'collect'), j.lane,
      j.weight, j.scan, j.blocked, j.jam
    ].join(' '))
  }
  return lines.join('\n') + '\n'
}

export function readPlan(file) {
  const meta = statSync(file)
  ensure(meta.isFile() && meta.size <= 2 ** 20, 'PLAN_SIZE')
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  plan(raw)
  return raw
}
