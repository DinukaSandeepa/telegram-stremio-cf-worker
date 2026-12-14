// Port of Backend/helper/zip_stream.py: find the STORED (uncompressed) file inside a zip so it can be seek-streamed.

export const STORED = 0

export interface ZipEntry {
  method: number
  name: string
  dataOffset: number
  size: number
  compSize: number
  hasDescriptor: boolean
}

const td = new TextDecoder()
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8)
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000
const u64 = (b: Uint8Array, o: number) => u32(b, o) + u32(b, o + 4) * 0x100000000

function sig(b: Uint8Array, o: number, c: number, d: number) {
  return b[o] === 0x50 && b[o + 1] === 0x4b && b[o + 2] === c && b[o + 3] === d
}

function rfind(b: Uint8Array, c: number, d: number): number {
  for (let i = b.length - 4; i >= 0; i--) if (sig(b, i, c, d)) return i
  return -1
}

function zip64Sizes(extra: Uint8Array, uncomp: number, comp: number, needOffset = false, offset = 0): [number, number, number] {
  let i = 0
  while (i + 4 <= extra.length) {
    const hid = u16(extra, i)
    const hsz = u16(extra, i + 2)
    const body = extra.subarray(i + 4, i + 4 + hsz)
    if (hid === 0x0001) {
      const vals: number[] = []
      for (let j = 0; j + 8 <= body.length; j += 8) vals.push(u64(body, j))
      let k = 0
      if (uncomp === 0xFFFFFFFF && k < vals.length) uncomp = vals[k++]
      if (comp === 0xFFFFFFFF && k < vals.length) comp = vals[k++]
      if (needOffset && offset === 0xFFFFFFFF && k < vals.length) offset = vals[k++]
      break
    }
    i += 4 + hsz
  }
  return [uncomp, comp, offset]
}

export function parseLocalHeader(buf: Uint8Array): ZipEntry | null {
  if (buf.length < 30 || !sig(buf, 0, 3, 4)) return null
  const flag = u16(buf, 6)
  const method = u16(buf, 8)
  let comp = u32(buf, 18)
  let uncomp = u32(buf, 22)
  const nameLen = u16(buf, 26)
  const extraLen = u16(buf, 28)
  const name = td.decode(buf.subarray(30, 30 + nameLen))
  const extra = buf.subarray(30 + nameLen, 30 + nameLen + extraLen)
  if (uncomp === 0xFFFFFFFF || comp === 0xFFFFFFFF) [uncomp, comp] = zip64Sizes(extra, uncomp, comp)
  return { method, name, dataOffset: 30 + nameLen + extraLen, size: uncomp, compSize: comp, hasDescriptor: (flag & 0x08) !== 0 }
}

function parseCentralDirectory(tail: Uint8Array, tailBase: number) {
  const eocd = rfind(tail, 5, 6)
  if (eocd < 0) return null
  let cdOffset = u32(tail, eocd + 16)
  const z64loc = rfind(tail, 6, 7)
  if (cdOffset === 0xFFFFFFFF && z64loc >= 0) {
    const rel = u64(tail, z64loc + 8) - tailBase
    if (rel >= 0 && rel < tail.length && sig(tail, rel, 6, 6)) cdOffset = u64(tail, rel + 48)
  }
  const o = cdOffset - tailBase
  if (o < 0 || o + 46 > tail.length || !sig(tail, o, 1, 2)) return null
  const method = u16(tail, o + 10)
  let comp = u32(tail, o + 20)
  let uncomp = u32(tail, o + 24)
  const nameLen = u16(tail, o + 28)
  const extraLen = u16(tail, o + 30)
  let localOffset = u32(tail, o + 42)
  const name = td.decode(tail.subarray(o + 46, o + 46 + nameLen))
  const extra = tail.subarray(o + 46 + nameLen, o + 46 + nameLen + extraLen)
  if (uncomp === 0xFFFFFFFF || comp === 0xFFFFFFFF || localOffset === 0xFFFFFFFF) {
    [uncomp, comp, localOffset] = zip64Sizes(extra, uncomp, comp, true, localOffset)
  }
  return { method, name, size: uncomp, compSize: comp, localOffset }
}

export async function resolveZipEntry(read: (start: number, length: number) => Promise<Uint8Array>, zipSize: number): Promise<ZipEntry | null> {
  try {
    const head = await read(0, Math.min(65536, zipSize))
    const lh = parseLocalHeader(head)
    if (lh && lh.method === STORED && lh.size > 0 && !lh.hasDescriptor && lh.dataOffset + lh.size <= zipSize) return lh

    const tailLen = Math.min(262144, zipSize)
    const tail = await read(zipSize - tailLen, tailLen)
    const cd = parseCentralDirectory(tail, zipSize - tailLen)
    if (!cd || cd.method !== STORED || cd.size <= 0) return lh

    const lh2 = parseLocalHeader(await read(cd.localOffset, Math.min(4096, zipSize - cd.localOffset)))
    if (!lh2) return null
    const dataOffset = cd.localOffset + lh2.dataOffset
    if (dataOffset + cd.size > zipSize) return null
    return { method: STORED, name: cd.name, dataOffset, size: cd.size, compSize: cd.compSize, hasDescriptor: false }
  } catch (e) {
    console.warn('[ZIP] Failed to resolve inner entry:', e)
    return null
  }
}
