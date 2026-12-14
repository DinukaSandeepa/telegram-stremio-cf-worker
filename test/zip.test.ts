import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveZipEntry } from '../src/zip.ts'
import { py } from './helpers.ts'

function fromB64(s: string): Uint8Array { return new Uint8Array(Buffer.from(s, 'base64')) }

async function check(zipB64: string, inner: string) {
  const zip = fromB64(zipB64)
  const content = fromB64(inner)
  const entry = await resolveZipEntry(async (s, l) => zip.slice(s, s + l), zip.length)
  assert.ok(entry)
  assert.equal(entry.method, 0)
  assert.equal(entry.size, content.length)
  assert.deepEqual(zip.subarray(entry.dataOffset, entry.dataOffset + entry.size), content)
  return entry
}

test('finds the stored file in a plain zip', async () => {
  const { zip, inner } = py(`
data = bytes((i * 7) % 251 for i in range(300000))
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z: z.writestr("folder/Movie.mkv", data)
print(json.dumps({"zip": base64.b64encode(buf.getvalue()).decode(), "inner": base64.b64encode(data).decode()}))`)
  const e = await check(zip, inner)
  assert.equal(e.name, 'folder/Movie.mkv')
})

test('falls back to the central directory when the local header has a data descriptor', async () => {
  const { zip, inner } = py(`
data = bytes((i * 13) % 251 for i in range(200000))
class NoSeek(io.RawIOBase):
    def __init__(self): self.b = bytearray()
    def writable(self): return True
    def write(self, x): self.b += x; return len(x)
raw = NoSeek()
with zipfile.ZipFile(raw, "w", zipfile.ZIP_STORED) as z:
    with z.open("Show.S01E01.mkv", "w") as f: f.write(data)
print(json.dumps({"zip": base64.b64encode(bytes(raw.b)).decode(), "inner": base64.b64encode(data).decode()}))`)
  const e = await check(zip, inner)
  assert.equal(e.name, 'Show.S01E01.mkv')
})

test('reports compressed archives as not streamable', async () => {
  const { zip } = py(`
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z: z.writestr("a.mkv", b"x" * 100000)
print(json.dumps({"zip": base64.b64encode(buf.getvalue()).decode()}))`)
  const z = fromB64(zip)
  const entry = await resolveZipEntry(async (s, l) => z.slice(s, s + l), z.length)
  assert.ok(entry)
  assert.notEqual(entry.method, 0)
})
