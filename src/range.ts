// Mirrors parse_range_header and _build_stream_headers in stream_routes.py

export class RangeError416 extends Error {
  size: number
  constructor(size: number) {
    super('Requested Range Not Satisfiable')
    this.size = size
  }
}

export function parseRange(header: string | null, size: number): { start: number, end: number } {
  if (!header) return { start: 0, end: size - 1 }
  let start: number, end: number
  const value = header.replace('bytes=', '').trim()
  const pieces = value.split('-')
  if (pieces.length !== 2) throw new RangeError416(size)
  const [a, b] = pieces
  if (a === '') {
    if (!/^\d+$/.test(b)) throw new RangeError416(size)
    start = size - Number(b)
    end = size - 1
  } else if (b === '') {
    if (!/^\d+$/.test(a)) throw new RangeError416(size)
    start = Number(a)
    end = size - 1
  } else {
    if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) throw new RangeError416(size)
    start = Number(a)
    end = Number(b)
  }
  if (start < 0) start = 0
  if (end >= size) end = size - 1
  if (end < start) throw new RangeError416(size)
  return { start, end }
}

export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '').replace(/"/g, '').trim() || 'file'
  // Python's quote(name, safe='') also escapes !'()*
  const quoted = encodeURIComponent(name).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  return `inline; filename="${ascii}"; filename*=UTF-8''${quoted}`
}

export function streamHeaders(mime: string, name: string, start: number, end: number, size: number, ranged: boolean): Headers {
  const h = new Headers({
    'Content-Type': mime,
    'Content-Disposition': contentDisposition(name),
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
    'Cache-Control': 'public, max-age=3600',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
  })
  if (ranged) h.set('Content-Range', `bytes ${start}-${end}/${size}`)
  return h
}

const MIME: Record<string, string> = {
  mkv: 'video/x-matroska', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', avi: 'video/x-msvideo',
  mov: 'video/quicktime', ts: 'video/mp2t', mp3: 'audio/mpeg', m4a: 'audio/mp4', flac: 'audio/flac',
  srt: 'application/x-subrip', zip: 'application/zip',
}

export function guessMime(name: string): string | undefined {
  const ext = name.split('.').pop()?.toLowerCase()
  return ext ? MIME[ext] : undefined
}
