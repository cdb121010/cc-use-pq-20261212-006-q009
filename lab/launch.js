import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensure, plan, wire } from './input.js'
import { identify } from '../evidence/image.js'

const source = fileURLToPath(new URL('../fixtures/chute.c', import.meta.url))
const flags = [
  '-std=c11', '-O1', '-Wall', '-Wextra', '-Werror',
  '-finstrument-functions', '-fno-optimize-sibling-calls', '-fPIE', '-pie'
]

function run(command, args, input = '', capture = false) {
  const options = {
    input,
    stdio: capture ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
    timeout: 20000,
    maxBuffer: 16 * 1024 * 1024,
    env: { PATH: process.env.PATH, LC_ALL: 'C' }
  }
  const result = spawnSync(command, args, options)
  if (result.error) throw result.error
  ensure(result.status === 0, 'LAB_PROCESS', {
    status: result.status, signal: result.signal,
    detail: result.stderr.toString().slice(0, 500)
  })
  return result
}

function checkTools() {
  ensure(process.platform === 'linux' && process.arch === 'x64', 'HOST')
  ensure(process.versions.node === '24.22.2', 'NODE_VERSION')
  const compiler = run('clang', ['--version']).stdout.toString().split('\n')[0]
  ensure(compiler.includes('clang version 14.0.6'), 'CLANG_VERSION', { compiler })
  return compiler
}

// Only the repository fixture is compiled and started. There is no target parameter.
export function laboratory(task) {
  const compiler = checkTools()
  const work = mkdtempSync(join(tmpdir(), 'quay-'))
  try {
    const path = join(work, 'chute')
    run('clang', [...flags, source, '-o', path])
    const listing = run('nm', ['-n', '-S', '--defined-only', path]).stdout.toString()
    const image = identify(readFileSync(path), listing, readFileSync(source), compiler)
    return task({
      image,
      capture(raw) {
        const schedule = plan(raw)
        const result = run(path, [], wire(schedule), true)
        return {
          raw: structuredClone(raw),
          image: structuredClone(image),
          bytes: result.output[3],
          receipts: result.stdout.toString('ascii')
        }
      }
    })
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
