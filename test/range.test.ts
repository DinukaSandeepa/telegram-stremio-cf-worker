import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRange, RangeError416, contentDisposition } from '../src/range.ts'
import { py } from './helpers.ts'

test('parses ranges like parse_range_header', () => {
  assert.deepEqual(parseRange(null, 1000), { start: 0, end: 999 })
  assert.deepEqual(parseRange('bytes=0-', 1000), { start: 0, end: 999 })
  assert.deepEqual(parseRange('bytes=100-199', 1000), { start: 100, end: 199 })
  assert.deepEqual(parseRange('bytes=900-5000', 1000), { start: 900, end: 999 })
  assert.deepEqual(parseRange('bytes=-100', 1000), { start: 900, end: 999 })
  assert.deepEqual(parseRange('bytes=-5000', 1000), { start: 0, end: 999 })
  assert.throws(() => parseRange('bytes=500-100', 1000), RangeError416)
  assert.throws(() => parseRange('bytes=1000-', 1000), RangeError416)
  assert.throws(() => parseRange('bytes=0-1,5-9', 1000), RangeError416)
  assert.throws(() => parseRange('bytes=abc-', 1000), RangeError416)
})

test('content disposition matches the app', () => {
  const names = ['Movie (2024).mkv', 'සිංහල උපසිරැසි.mkv', "It's \"Fine\"!*.mp4", 'a~b_c-d.e']
  const expected: string[] = py(`
from urllib.parse import quote
def cd(file_name, disposition="inline"):
    ascii_fallback = file_name.encode("ascii", "ignore").decode("ascii").replace('"', "").strip() or "file"
    return f"{disposition}; filename=\\"{ascii_fallback}\\"; filename*=UTF-8''{quote(file_name, safe='')}"
print(json.dumps([cd(n) for n in json.loads(sys.argv[1])]))`, JSON.stringify(names))
  names.forEach((n, i) => assert.equal(contentDisposition(n), expected[i]))
})
