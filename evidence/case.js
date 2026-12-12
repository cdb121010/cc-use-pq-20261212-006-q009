import { mkdirSync, existsSync, lstatSync, readFileSync, writeFileSync,
  rmSync, renameSync, mkdtempSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { ensure, fields } from '../lab/input.js'
import { inspect } from '../dock/inspect.js'
import { hash } from './image.js'

const parts = {
  'plan.json': 2 ** 20,
  'image.json': 16384,
  'calls.qy': 16 * 2 ** 20,
  'receipts.txt': 2 ** 20
}

function text(object) {
  return Buffer.from(JSON.stringify(object) + '\n')
}

function regular(path, max) {
  const info = lstatSync(path)
  ensure(info.isFile() && info.size <= max, 'CASE_PART', { file: basename(path) })
  return readFileSync(path)
}

function table(entries) {
  const result = {}
  for (const [name, data] of Object.entries(entries)) {
    ensure(data.length <= parts[name], 'CASE_SIZE', { name })
    result[name] = { size: data.length, digest: hash(data) }
  }
  return result
}

function assemble(bundle) {
  return {
    'plan.json': text(bundle.raw),
    'image.json': text(bundle.image),
    'calls.qy': bundle.bytes,
    'receipts.txt': Buffer.from(bundle.receipts)
  }
}

function headline(report) {
  return {
    name: report.name,
    image: report.image,
    trace: report.trace,
    jobs: report.jobs.length,
    frames: report.frames,
    verdict: report.verdict,
    terminal: report.terminal
  }
}

export function save(directory, bundle) {
  const dest = resolve(directory)
  ensure(!existsSync(dest), 'CASE_EXISTS', { directory })
  const report = inspect(bundle)
  const files = assemble(bundle)
  const manifest = {
    format: 'quay/1',
    summary: headline(report),
    files: table(files)
  }
  mkdirSync(dirname(dest), { recursive: true })
  const scratch = mkdtempSync(join(dirname(dest), '.capture-'))
  try {
    for (const [name, data] of Object.entries(files)) {
      writeFileSync(join(scratch, name), data, { flag: 'wx' })
    }
    writeFileSync(join(scratch, 'manifest.json'), text(manifest), { flag: 'wx' })
    const checked = load(scratch)
    ensure(checked.report.trace === report.trace, 'CASE_ROUNDTRIP')
    ensure(!existsSync(dest), 'CASE_EXISTS', { directory })
    renameSync(scratch, dest)
    return report
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true })
    throw error
  }
}

export function load(directory) {
  const manifest = JSON.parse(regular(join(directory, 'manifest.json'), 256 * 1024))
  fields(manifest, ['format', 'summary', 'files'], 'manifest')
  ensure(manifest.format === 'quay/1', 'CASE_VERSION')
  fields(manifest.files, Object.keys(parts), 'manifest.files')
  const files = {}
  for (const [name, max] of Object.entries(parts)) {
    const expected = manifest.files[name]
    fields(expected, ['size', 'digest'], name)
    const bytes = regular(join(directory, name), max)
    ensure(bytes.length === expected.size && hash(bytes) === expected.digest,
      'CASE_DIGEST', { name })
    files[name] = bytes
  }
  const bundle = {
    raw: JSON.parse(files['plan.json']),
    image: JSON.parse(files['image.json']),
    bytes: files['calls.qy'],
    receipts: files['receipts.txt'].toString('utf8')
  }
  const report = inspect(bundle)
  ensure(JSON.stringify(headline(report)) === JSON.stringify(manifest.summary), 'CASE_SUMMARY')
  return { bundle, report }
}

export function replay(lab, directory) {
  const archived = load(directory)
  ensure(lab.image.sha256 === archived.bundle.image.sha256 &&
    lab.image.source === archived.bundle.image.source, 'BUILD_MISMATCH')
  const actual = lab.capture(archived.bundle.raw)
  const fresh = inspect(actual)
  const before = archived.bundle.bytes
  const after = actual.bytes
  let first = 0
  const limit = Math.min(before.length, after.length)
  while (first < limit && before[first] === after[first]) first++
  const identical = first === limit && before.length === after.length
  return {
    name: fresh.name,
    sameTrace: identical,
    firstDifferentByte: identical ? null : first,
    sameReceipts: actual.receipts === archived.bundle.receipts,
    recorded: headline(archived.report),
    repeated: headline(fresh)
  }
}
