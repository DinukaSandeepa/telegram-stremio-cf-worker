/**
 * Telegram downloads start at a 512 KB boundary. Given the chunks that begin at `offset`,
 * yield only bytes [start, end] (inclusive, absolute positions) and stop once `end` is reached.
 */
export async function* sliceChunks(chunks: AsyncIterable<Uint8Array>, offset: number, start: number, end: number): AsyncGenerator<Uint8Array> {
  let cursor = offset
  let pos = start
  for await (const chunk of chunks) {
    const chunkEnd = cursor + chunk.length - 1
    if (chunkEnd >= pos) {
      const from = pos - cursor
      const to = Math.min(chunk.length, end - cursor + 1)
      if (to > from) {
        yield chunk.subarray(from, to)
        pos = cursor + to
      }
    }
    cursor += chunk.length
    if (pos > end) return
  }
}

/** Which byte ranges of each part make up [start, end] of the parts joined end to end */
export function splitAcrossParts(sizes: number[], start: number, end: number): { index: number, start: number, end: number }[] {
  const out: { index: number, start: number, end: number }[] = []
  let at = 0
  sizes.forEach((size, index) => {
    const pStart = at
    const pEnd = at + size - 1
    at += size
    if (size <= 0 || pEnd < start || pStart > end) return
    out.push({ index, start: Math.max(start, pStart) - pStart, end: Math.min(end, pEnd) - pStart })
  })
  return out
}
