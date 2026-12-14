import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sliceChunks, splitAcrossParts } from '../src/slice.ts'

const PART = 512 * 1024

function fileBytes(size: number): Uint8Array {
  const b = new Uint8Array(size)
  for (let i = 0; i < size; i++) b[i] = (i * 31 + (i >> 9)) & 0xff
  return b
}

// Imitates Telegram: chunks of PART bytes starting at an aligned offset
async function* download(file: Uint8Array, offset: number) {
  for (let o = offset; o < file.length; o += PART) yield file.subarray(o, Math.min(o + PART, file.length))
}

async function collect(it: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = []
  for await (const p of it) parts.push(p)
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
  let n = 0
  for (const p of parts) { out.set(p, n); n += p.length }
  return out
}

test('serves exact byte ranges from aligned Telegram chunks', async () => {
  const file = fileBytes(3 * PART + 12345)
  const cases: [number, number][] = [[0, file.length - 1], [0, 0], [1, 1], [PART - 1, PART], [PART, 2 * PART - 1],
    [123, 2 * PART + 77], [file.length - 1, file.length - 1], [3 * PART, file.length - 1], [700000, 700000 + 4095]]
  for (let i = 0; i < 40; i++) {
    const a = Math.floor(Math.random() * file.length)
    cases.push([a, a + Math.floor(Math.random() * (file.length - a))])
  }
  for (const [start, end] of cases) {
    const offset = start - (start % PART)
    const got = await collect(sliceChunks(download(file, offset), offset, start, end))
    assert.equal(got.length, end - start + 1, `length for ${start}-${end}`)
    assert.deepEqual(got, file.subarray(start, end + 1), `bytes for ${start}-${end}`)
  }
})

test('stops reading once the range is served', async () => {
  const file = fileBytes(10 * PART)
  let pulled = 0
  async function* counting() { for await (const c of download(file, 0)) { pulled++; yield c } }
  await collect(sliceChunks(counting(), 0, 10, PART + 5))
  assert.equal(pulled, 2)
})

test('splits a range across split-upload parts', () => {
  assert.deepEqual(splitAcrossParts([100, 100, 100], 0, 299), [{ index: 0, start: 0, end: 99 }, { index: 1, start: 0, end: 99 }, { index: 2, start: 0, end: 99 }])
  assert.deepEqual(splitAcrossParts([100, 100, 100], 150, 160), [{ index: 1, start: 50, end: 60 }])
  assert.deepEqual(splitAcrossParts([100, 100, 100], 99, 100), [{ index: 0, start: 99, end: 99 }, { index: 1, start: 0, end: 0 }])
  assert.deepEqual(splitAcrossParts([100, 50], 120, 149), [{ index: 1, start: 20, end: 49 }])
})
