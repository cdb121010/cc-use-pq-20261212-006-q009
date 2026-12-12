import test from 'node:test'
import assert from 'node:assert/strict'
import { laboratory } from '../lab/launch.js'
import { plan, wire } from '../lab/input.js'
import { identify, Image } from '../evidence/image.js'
import { Decoder } from '../evidence/frames.js'
import { locate } from '../evidence/calls.js'
import { inspect } from '../dock/inspect.js'
import { alter, day, input, send, pickup } from './shared.js'

test('controller request binds printed tokens to original labels', () => {
  const schedule = plan(input([
    send('Q', { jam: [0, 2], blocked: [2], scan: 'blur' }),
    pickup('Q', 10),
    send('B', { at: 10, weight: 65535, scan: 'bad' })
  ]))
  assert.equal(schedule.jobs[0].token, schedule.jobs[1].token)
  assert.equal(schedule.jobs[2].token, 2)
  assert.deepEqual(wire(schedule).trimEnd().split('\n'), [
    '1 1 1',
    '0 1 0 0 25 1 4 5',
    '10 1 1 0 0 0 0 0',
    '10 2 0 0 65535 2 0 0'
  ])
})

test('plans reject ambiguous and malformed evidence requests', () => {
  const bad = (jobs, code) => assert.throws(() => plan(input(jobs)), code)
  bad([], /JOB_COUNT/)
  bad([send('A'), send('A')], /DUPLICATE_BOX/)
  bad([pickup('B')], /UNKNOWN_BOX/)
  bad([send('X'), { ...pickup('X'), lane: 1 }], /UNKNOWN_FIELD/)
  bad([send('X', { at: 11 }), pickup('X', 10)], /TIME_ORDER/)
  bad([send('!')], /LABEL/)
  bad([send('x', { lane: 3 })], /INTEGER/)
  bad([send('x', { weight: 0 })], /INTEGER/)
  bad([send('x', { weight: 65536 })], /INTEGER/)
  bad([send('x', { weight: 2.5 })], /INTEGER/)
  bad([send('x', { scan: 'retry' })], /SCAN/)
  bad([send('x', { jam: [0, 0] })], /REPEATED_LANE/)
  bad([send('x', { blocked: [3] })], /INTEGER/)
  bad([send('x', { blocked: null })], /LANES/)
  bad([send('x', { action: 'late' })], /ACTION/)
  assert.throws(() => plan(input([send('x')], [1, 1])), /CAPACITY/)
  assert.throws(() => plan(input([send('x')], [0, 1, 1])), /INTEGER/)
  assert.throws(() => plan({ ...day(), extra: true }), /UNKNOWN_FIELD/)
  assert.throws(() => plan(input(Array(4097))), /JOB_COUNT/)
})

const bundle = laboratory(lab => lab.capture(day()))
const image = new Image(bundle.image)
const report = inspect(bundle)

test('PIE image identity and range bounds', () => {
  assert.equal(bundle.image.platform, 'linux-x64-pie')
  assert.equal(bundle.image.sha256.length, 64)
  assert.equal(image.names.size, 9)
  const lamp = image.names.get('light')
  assert.equal(image.resolve(lamp.start, true).name, 'light')
  assert.equal(image.resolve(lamp.end - 1).offset, lamp.end - 1 - lamp.start)
  assert.throws(() => image.resolve(lamp.start + 1, true), /UNMAPPED_PC/)
  assert.throws(() => image.resolve(0), /UNMAPPED_PC/)
  assert.throws(() => image.resolve(2n ** 62n), /ADDRESS_RANGE/)
  const clone = structuredClone(bundle.image)
  clone.symbols[0].start = clone.symbols[1].start
  assert.throws(() => new Image(clone), /SYMBOL_OVERLAP/)
  clone.symbols[0].name = clone.symbols[1].name
  assert.throws(() => new Image(clone), /SYMBOL_NAME/)
  clone.symbols.pop()
  assert.throws(() => new Image(clone), /SYMBOL_COUNT/)
  assert.throws(() => identify(Buffer.alloc(4), '', '', ''), /ELF_HEADER/)
})

test('all alignments produce the same call tree and inventory', () => {
  for (const size of [1, 2, 7, 13, 47, 48, 49, 97, 1023, 65536]) {
    const read = inspect(bundle, size)
    assert.deepEqual(read, report)
  }
  const decoder = new Decoder(image)
  const frames = []
  decoder.push(Buffer.alloc(0), e => frames.push(e))
  decoder.push(bundle.bytes, e => frames.push(e))
  assert.equal(decoder.finish(), 86)
  assert.equal(frames[0].method, 'operate')
  assert.equal(frames[0].caller, 'main')
  assert.equal(frames[0].pc, image.names.get('operate').start.toString(16))
  assert.equal(frames.at(-1).tick, 84)
  assert.throws(() => decoder.finish(), /DECODER_CLOSED/)
})

test('bad bytes do not yield a partial verdict', () => {
  const bad = Buffer.from(bundle.bytes)
  bad[27] ^= 1
  assert.throws(() => inspect({ ...bundle, bytes: bad }), /FRAME_SUM/)
  for (const count of [1, 31, 47]) {
    const bytes = bad.subarray(0, count)
    assert.throws(() => inspect({ ...bundle, bytes }), /PARTIAL_FRAME/)
  }
  assert.throws(() => inspect({ ...bundle, bytes: Buffer.alloc(0) }), /EMPTY_TRACE/)
  const cut = end => ({ ...bundle, bytes: bundle.bytes.subarray(0, end) })
  assert.throws(() => inspect(cut(11 * 48)), /UNCLOSED/)
  assert.throws(() => inspect(cut(12 * 48)), /MISSING_JOBS/)
  const decoder = new Decoder(image)
  assert.throws(() => decoder.push(bad, () => {}), /FRAME_SUM/)
  assert.throws(() => decoder.push(bundle.bytes, () => {}), /DECODER_CLOSED/)
})

test('well-formed rows with impossible state are rejected', () => {
  const corrupt = (i, fn, error) => {
    assert.throws(() => inspect(alter(bundle, i, fn)), error)
  }
  corrupt(1, b => b.writeUInt32LE(1, 4), /SEQUENCE/)
  corrupt(4, b => b.writeUInt32LE(0, 8), /TIME_REVERSED/)
  corrupt(0, b => b.writeUInt32LE(5, 8), /DISPATCH_TIME/)
  corrupt(0, b => b.writeUInt32LE(2, 12), /JOB_ORDER/)
  corrupt(1, b => b.writeUInt32LE(3, 40), /JOB_MISMATCH/)
  corrupt(2, b => b.writeBigUInt64LE(0n, 16), /UNMAPPED_PC/)
  corrupt(0, b => { b[3] = 0 }, /EDGE/)
  corrupt(0, b => { b[3] = 2 }, /ORPHAN_EXIT/)
  corrupt(0, b => { b[32] = 6 }, /LANE/)
  corrupt(0, b => { b[33] = 9 }, /STATE/)
  corrupt(0, b => { b[33] = 1 }, /STALE_JOB/)
  corrupt(0, b => { b[34] = 1 }, /STOCK_MISMATCH/)
  corrupt(3, b => b.writeUInt32LE(1, 8), /CLOCK_COST/)
  corrupt(7, b => { b[34] = 0 }, /STOCK_MISMATCH/)
  corrupt(9, b => { b[33] = 6 }, /OUTCOME/)
  corrupt(11, b => b.writeBigUInt64LE(BigInt(image.names.get('main').start), 24), /UNPAIRED/)
})

test('index lookup gives innermost edge and byte offset', () => {
  for (let seq = 1; seq <= report.frames; seq++) {
    const record = locate(report.jobs, seq)
    const inner = record.path.at(-1)
    assert.equal(record.byte, (seq - 1) * 48)
    assert.equal(record.path[0].method, 'operate')
    assert.equal(inner.depth, record.path.length - 1)
    assert.equal(record.edge === 'enter' ? inner.first : inner.last, seq)
  }
  assert.equal(locate(report.jobs, 0), null)
  assert.equal(locate(report.jobs, 87), null)
  const job = locate(report.jobs, 16)
  assert.equal(job.number, 2)
  assert.equal(job.path.at(-1).status, 'unreadable')
  assert.deepEqual(job.path.map(c => c.method), ['operate', 'identify', 'light'])
})
