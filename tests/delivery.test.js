import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { command } from '../desk.js'
import { laboratory } from '../lab/launch.js'
import { readPlan } from '../lab/input.js'
import { load, save, replay } from '../evidence/case.js'
import { inspect } from '../dock/inspect.js'
import { compare } from '../dock/compare.js'
import { describe, describeDiff } from '../dock/explain.js'
import { scratch, send, pickup, input, day } from './shared.js'

const [bundle, alternate] = laboratory(lab => [
  lab.capture(day()), lab.capture(readPlan('samples/diversion.json'))
])
const original = inspect(bundle)
const slips = bundle.receipts.trimEnd().split('\n')
function changeSlips(lines) {
  return inspect({ ...bundle, receipts: lines.join('\n') })
}

test('reconciliation is independent of inventory and printed order', () => {
  const inverted = changeSlips(slips.toReversed())
  assert.deepEqual(inverted.terminal, original.terminal)
  assert.equal(inverted.jobs[0].receipt.state, 'matched')
  assert.deepEqual(inverted.jobs[0].receipt.lines, [8])
  const duplicate = changeSlips([...slips, slips[0]])
  assert.equal(duplicate.verdict, 'RECONCILE')
  assert.deepEqual(duplicate.jobs[0].receipt, { state: 'duplicate', lines: [1, 9] })
  assert.equal(duplicate.jobs[0].flags[0], 'receipt-duplicate')
  const none = changeSlips([])
  assert.ok(none.jobs.every(j => j.receipt.state === 'missing'))
  assert.equal(none.verdict, 'RECONCILE')
  assert.deepEqual(none.changes, original.changes)
  const bad = changeSlips([...slips, '999 1 1 0 0', '1 2 3', '', '-1 2 3 0 0'])
  assert.deepEqual(bad.receiptIssues.map(x => x.reason),
    ['unknown', 'malformed', 'malformed', 'malformed'])
  assert.equal(bad.verdict, 'RECONCILE')
  assert.ok(bad.jobs.every(j => j.receipt.state === 'matched'))
})

test('a conflicting second receipt is not a harmless duplicate', () => {
  const conflict = changeSlips([...slips, '1 23 1 2 99'])
  const one = conflict.jobs[0]
  assert.equal(one.receipt.state, 'conflict')
  assert.ok(one.receipt.differences.every(x => x.line === 9))
  const byName = new Map(one.receipt.differences.map(x => [x.key, x]))
  assert.equal(byName.get('token').printed, 23)
  assert.equal(byName.get('lane').expected, 0)
  assert.equal(byName.get('tick').expected, 8)
  assert.equal(one.status, 'loaded')
  assert.deepEqual(one.after, [1, 0, 0])
  assert.equal(conflict.trace, original.trace)
  const diff = compare(original, conflict)
  assert.deepEqual(diff.differences[0].changes, ['receipt'])
  assert.equal(diff.first, null)
  assert.equal(diff.unchanged, 7)
})

test('comparison locates a changed gate before its ancestors exit', () => {
  const other = inspect(alternate)
  const diff = compare(original, other)
  assert.equal(diff.first.key, 'send:A01:1')
  assert.equal(diff.first.decision.left.first, 9)
  assert.equal(diff.first.decision.right.last, 10)
  assert.equal(diff.first.decision.right.outcome, 'jammed')
  assert.equal(diff.first.decision.left.method, 'gate')
  assert.ok(diff.first.changes.includes('service'))
  assert.ok(diff.first.changes.includes('balance'))
  assert.ok(diff.differences.some(row => row.changes.includes('queue')))
  const inverse = compare(other, original)
  assert.equal(inverse.first.serviceDelta, -diff.first.serviceDelta)
  assert.deepEqual(inverse.lanes[0].arrived, diff.lanes[0].departed)
  assert.match(describeDiff(diff), /FIRST send:A01:1 gate:loaded:#9..10/)
  assert.match(describe(original), /EXCEPTIONS receipt_issues=0/)
  assert.deepEqual(compare(original, original).differences, [])
  assert.throws(() => compare(original, { ...other, image: 'x' }), /BUILD_MISMATCH/)
  assert.throws(() => compare(original, { ...other, source: 'y' }), /BUILD_MISMATCH/)
})

test('extra collections do not shift unrelated job identities', () => {
  laboratory(lab => {
    const common = [send('first'), pickup('first')]
    const x = inspect(lab.capture(input([...common, send('old')])))
    const y = inspect(lab.capture(input([...common, pickup('first'), send('new')])))
    assert.equal(x.verdict, 'BALANCED')
    const diff = compare(x, y)
    assert.equal(diff.unchanged, 2)
    assert.equal(diff.first, null)
    const keys = diff.differences.map(d => [d.key, d.kind])
    assert.deepEqual(keys, [
      ['send:old:1', 'removed'],
      ['collect:first:2', 'added'],
      ['send:new:1', 'added']
    ])
    assert.deepEqual(diff.lanes[0].arrived, ['new'])
    assert.deepEqual(diff.lanes[0].departed, ['old'])
  })
})

test('capture survives a fresh compile and refuses overwrite', () => {
  scratch(dir => {
    assert.deepEqual(save(dir, bundle), original)
    assert.equal(readdirSync(dir).length, 5)
    const archived = load(dir)
    assert.deepEqual(archived.bundle, bundle)
    assert.deepEqual(archived.report, original)
    assert.throws(() => save(dir, alternate), /CASE_EXISTS/)
    const result = laboratory(lab => replay(lab, dir))
    assert.equal(result.firstDifferentByte, null)
    assert.equal(result.sameReceipts, true)
    assert.equal(result.sameTrace, true)
    assert.deepEqual(result.recorded, result.repeated)
    assert.throws(() => replay({ image: {} }, dir), /BUILD_MISMATCH/)
  })
})

test('replay separates missing slips from different native bytes', () => {
  scratch(dir => {
    save(dir, { ...bundle, receipts: '' })
    const result = laboratory(lab => replay(lab, dir))
    assert.equal(result.sameReceipts, false)
    assert.equal(result.sameTrace, true)
    assert.equal(result.recorded.verdict, 'RECONCILE')
    assert.equal(result.repeated.verdict, 'EXCEPTIONS')
    const changed = replay({ image: bundle.image, capture: () => alternate }, dir)
    assert.equal(changed.sameTrace, false)
    assert.ok(changed.firstDifferentByte >= 0)
    const index = changed.firstDifferentByte
    assert.notEqual(bundle.bytes[index], alternate.bytes[index])
    assert.deepEqual(bundle.bytes.subarray(0, index), alternate.bytes.subarray(0, index))
  })
})

test('an invalid capture leaves no case and no valid part can mask a changed one', () => {
  scratch(dir => {
    assert.throws(() => save(dir, { ...bundle, bytes: Buffer.alloc(0) }), /EMPTY_TRACE/)
    assert.equal(existsSync(dir), false)
    save(dir, bundle)
    const header = join(dir, 'manifest.json')
    const manifest = JSON.parse(readFileSync(header))
    for (const name of Object.keys(manifest.files)) {
      const path = join(dir, name)
      const bytes = readFileSync(path)
      const changed = Buffer.from(bytes)
      changed[0] ^= 1
      writeFileSync(path, changed)
      assert.throws(() => load(dir), /CASE_DIGEST/)
      writeFileSync(path, bytes)
    }
    assert.deepEqual(load(dir).report, original)
    manifest.summary.jobs++
    writeFileSync(header, JSON.stringify(manifest))
    assert.throws(() => load(dir), /CASE_SUMMARY/)
    manifest.format = 'quay/9'
    writeFileSync(header, JSON.stringify(manifest))
    assert.throws(() => load(dir), /CASE_VERSION/)
  })
})

test('desk commands read saved evidence with the same frame and time boundaries', () => {
  scratch(dir => {
    const capture = command(['capture', 'samples/day.json', dir])
    assert.equal(capture, describe(original))
    assert.equal(command(['review', dir]), capture)
    const query = (verb, ...args) => JSON.parse(command([verb, dir, ...args, '--json']))
    assert.equal(query('frame', '10').byte, 432)
    assert.equal(query('slots', '0').running, 1)
    assert.equal(query('why', '4').box, 'D04')
    assert.equal(query('window', '0', '1').service, 1)
    assert.equal(query('box', 'B02').current, 1)
    assert.equal(query('diff', dir).unchanged, 8)
    assert.throws(() => query('frame', '87'), /NO_FRAME/)
    assert.throws(() => query('slots', '01'), /INDEX/)
    assert.throws(() => query('why', '-4'), /INDEX/)
    assert.throws(() => query('window', '2'), /ARGUMENTS/)
  })
  assert.match(command([]), /capture PLAN NEW_DIR/)
  const bad = spawnSync(process.execPath, ['desk.js', 'other'], { encoding: 'utf8' })
  assert.equal(bad.status, 2)
  assert.equal(bad.stdout, '')
  assert.match(bad.stderr, /COMMAND/)
})
