import { pathToFileURL } from 'node:url'
import { readPlan, ensure, integer } from './lab/input.js'
import { laboratory } from './lab/launch.js'
import { inspect, boxHistory, occupancy } from './dock/inspect.js'
import { compare } from './dock/compare.js'
import { window } from './evidence/timing.js'
import { locate } from './evidence/calls.js'
import { load, save, replay } from './evidence/case.js'
import { describe, describeDiff, explain } from './dock/explain.js'

const commands = {
  check: [],
  run: ['PLAN'],
  capture: ['PLAN', 'NEW_DIR'],
  review: ['DIR'],
  repeat: ['DIR'],
  compare: ['PLAN_A', 'PLAN_B'],
  diff: ['DIR_A', 'DIR_B'],
  box: ['DIR', 'BOX'],
  why: ['DIR', 'JOB'],
  frame: ['DIR', 'SEQ'],
  slots: ['DIR', 'TICK'],
  window: ['DIR', 'START', 'END']
}

function help() {
  const lines = ['node desk.js COMMAND ... [--json]']
  for (const [name, args] of Object.entries(commands)) {
    lines.push('  ' + name + ' ' + args.join(' '))
  }
  return lines.join('\n')
}

function index(value, min = 1) {
  ensure(/^(0|[1-9][0-9]*)$/.test(value), 'INDEX', { value })
  return integer(Number(value), min, 2 ** 32 - 1, 'argument')
}

function verify() {
  const raw = {
    name: 'selfcheck',
    capacity: [1, 1, 1],
    jobs: [
      { box: 'unit', at: 0, lane: 2, weight: 40, jam: [2] },
      { box: 'unit', at: 2, action: 'collect' }
    ]
  }
  return laboratory(lab => {
    const result = inspect(lab.capture(raw))
    ensure(result.jobs[0].lane === 0 && result.jobs[1].status === 'cleared', 'SELF_CHECK')
    return {
      platform: lab.image.platform,
      compiler: lab.image.compiler,
      node: process.versions.node,
      symbols: lab.image.symbols.length,
      frames: result.frames,
      image: result.image
    }
  })
}

function dispatch(name, a, b, c) {
  switch (name) {
    case 'check':
      return verify()
    case 'capture':
      return laboratory(lab => save(b, lab.capture(readPlan(a))))
    case 'run':
      return laboratory(lab => inspect(lab.capture(readPlan(a))))
    case 'review':
      return load(a).report
    case 'repeat':
      return laboratory(lab => replay(lab, a))
    case 'compare':
      return laboratory(lab => {
        const left = inspect(lab.capture(readPlan(a)))
        const right = inspect(lab.capture(readPlan(b)))
        return compare(left, right)
      })
    case 'diff':
      return compare(load(a).report, load(b).report)
    case 'why':
      return explain(load(a).report, index(b))
    case 'box':
      return boxHistory(load(a).report, b)
    case 'window':
      return window(load(a).report, index(b, 0), index(c, 1))
    case 'slots':
      return occupancy(load(a).report, index(b, 0))
    case 'frame': {
      const item = locate(load(a).report.jobs, index(b))
      ensure(item, 'NO_FRAME', { sequence: b })
      return item
    }
  }
}

export function command(args) {
  const params = args.slice()
  const json = params.at(-1) === '--json'
  if (json) params.pop()
  const name = params.shift()
  if (!name || name === '--help') return help()
  ensure(Object.hasOwn(commands, name), 'COMMAND', { name })
  ensure(params.length === commands[name].length, 'ARGUMENTS', { name, expected: commands[name] })
  const value = dispatch(name, ...params)
  if (!json) {
    if (['run', 'capture', 'review'].includes(name)) return describe(value)
    if (['compare', 'diff'].includes(name)) return describeDiff(value)
  }
  return JSON.stringify(value, null, json ? 0 : 2)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(command(process.argv.slice(2)))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
