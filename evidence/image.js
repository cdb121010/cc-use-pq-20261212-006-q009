import { createHash } from 'node:crypto'
import { ensure, fields, integer } from '../lab/input.js'

export const stages = [
  'main', 'operate', 'identify', 'light', 'divert', 'reserve', 'gate', 'unwind', 'collect'
]

export function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function identify(binary, listing, source, compiler) {
  ensure(binary.length >= 64 && binary.readUInt32BE(0) === 0x7f454c46, 'ELF_HEADER')
  ensure(binary[4] === 2 && binary[5] === 1 && binary[6] === 1, 'ELF_ENCODING')
  ensure(binary.readUInt16LE(16) === 3 && binary.readUInt16LE(18) === 62, 'ELF_TARGET')
  const symbols = []
  for (const line of listing.split('\n')) {
    const parts = line.trim().split(/\s+/)
    if (parts.length !== 4 || !stages.includes(parts[3])) continue
    ensure(/^[Tt]$/.test(parts[2]), 'NOT_CODE', { name: parts[3] })
    const [start, bytes] = parts.slice(0, 2).map(value => {
      ensure(/^[a-f0-9]+$/i.test(value), 'SYMBOL_ENCODING')
      return Number.parseInt(value, 16)
    })
    symbols.push({ name: parts[3], start, bytes })
  }
  const image = {
    platform: 'linux-x64-pie',
    sha256: hash(binary),
    source: hash(source),
    compiler,
    symbols
  }
  new Image(image)
  return image
}

export class Image {
  constructor(metadata) {
    fields(metadata, ['platform', 'sha256', 'source', 'compiler', 'symbols'], 'image')
    ensure(metadata.platform === 'linux-x64-pie', 'PLATFORM')
    for (const key of ['source', 'sha256']) {
      ensure(typeof metadata[key] === 'string' && /^[a-f0-9]{64}$/.test(metadata[key]),
        'IMAGE_HASH', { key })
    }
    ensure(typeof metadata.compiler === 'string' && metadata.compiler.includes('clang'),
      'COMPILER')
    ensure(Array.isArray(metadata.symbols) && metadata.symbols.length === stages.length,
      'SYMBOL_COUNT')
    this.ranges = []
    this.names = new Map()
    for (const entry of metadata.symbols) {
      fields(entry, ['name', 'start', 'bytes'], 'symbol')
      const { name, start, bytes } = entry
      ensure(stages.includes(name) && !this.names.has(name), 'SYMBOL_NAME', { name })
      integer(start, 1, 2 ** 32 - 1, 'start')
      integer(bytes, 1, 2 ** 20, 'bytes')
      const value = { name, start, end: start + bytes }
      this.ranges.push(value)
      this.names.set(name, value)
    }
    this.ranges.sort((a, b) => a.start - b.start)
    for (let i = 1; i < this.ranges.length; i++) {
      ensure(this.ranges[i - 1].end <= this.ranges[i].start, 'SYMBOL_OVERLAP')
    }
  }

  resolve(address, exact = false) {
    const offset = Number(address)
    ensure(Number.isSafeInteger(offset), 'ADDRESS_RANGE')
    const found = this.ranges.find(s => s.start <= offset && offset < s.end)
    ensure(found && (!exact || found.start === offset), 'UNMAPPED_PC', { offset, exact })
    return { name: found.name, offset: offset - found.start }
  }
}
