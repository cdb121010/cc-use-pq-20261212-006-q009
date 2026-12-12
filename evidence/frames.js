import { ensure } from '../lab/input.js'

export const WIDTH = 48
export const outcomes = [
  'ready', 'loaded', 'unreadable', 'oversize', 'closed', 'full', 'jammed', 'absent', 'cleared'
]

export function checksum(data) {
  let value = 2166136261
  for (const byte of data) value = Math.imul(value ^ byte, 16777619)
  return value >>> 0
}

function decode(row, expected, image) {
  const context = { expected, byte: (expected - 1) * WIDTH }
  ensure(row[0] === 81 && row[1] === 89 && row[2] === 1, 'FRAME_HEADER', context)
  ensure(checksum(row.subarray(0, 44)) === row.readUInt32LE(44), 'FRAME_SUM', context)
  const seq = row.readUInt32LE(4)
  ensure(seq === expected, 'SEQUENCE', { ...context, seq })
  ensure(row[3] === 1 || row[3] === 2, 'EDGE', context)
  ensure(row[32] <= 2 || row[32] === 255, 'LANE', context)
  ensure(row[33] < outcomes.length && row[37] <= 1, 'STATE', context)
  const entry = image.resolve(row.readBigUInt64LE(16), true)
  const site = image.resolve(row.readBigUInt64LE(24))
  return {
    seq,
    byte: context.byte,
    tick: row.readUInt32LE(8),
    job: row.readUInt32LE(12),
    enter: row[3] === 1,
    method: entry.name,
    pc: row.readBigUInt64LE(16).toString(16),
    caller: site.name,
    site: site.offset,
    lane: row[32] === 255 ? null : row[32],
    status: outcomes[row[33]],
    used: Array.from(row.subarray(34, 37)),
    action: row[37] ? 'collect' : 'send',
    weight: row.readUInt16LE(38),
    token: row.readUInt32LE(40)
  }
}

export class Decoder {
  #buffer = Buffer.alloc(WIDTH)
  #filled = 0
  #next = 1
  #tick = 0
  #closed = false

  constructor(image) {
    this.image = image
  }

  push(chunk, emit) {
    ensure(!this.#closed, 'DECODER_CLOSED')
    ensure(Buffer.isBuffer(chunk), 'BUFFER')
    let offset = 0
    try {
      while (offset < chunk.length) {
        const count = Math.min(chunk.length - offset, WIDTH - this.#filled)
        chunk.copy(this.#buffer, this.#filled, offset, offset + count)
        this.#filled += count
        offset += count
        if (this.#filled === WIDTH) {
          const event = decode(this.#buffer, this.#next, this.image)
          ensure(event.tick >= this.#tick, 'TIME_REVERSED', { seq: event.seq })
          this.#tick = event.tick
          this.#filled = 0
          this.#next++
          emit(event)
        }
      }
    } catch (error) {
      this.#closed = true
      throw error
    }
  }

  finish() {
    ensure(!this.#closed, 'DECODER_CLOSED')
    this.#closed = true
    ensure(this.#filled === 0, 'PARTIAL_FRAME', { seq: this.#next, remaining: this.#filled })
    ensure(this.#next > 1, 'EMPTY_TRACE')
    return this.#next - 1
  }
}
