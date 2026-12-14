import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifyLink, signRequest, verifyRequest } from '../src/sign.ts'
import { py } from './helpers.ts'

test('accepts links signed by the app and rejects tampered ones', async () => {
  const { token, id, exp, sig } = py(`
exp = int(time.time()) + 48*3600
token, id = "abc123TOKEN", encode_string({"chat_id": 123, "msg_id": 7})
print(json.dumps({"token": token, "id": id, "exp": str(exp), "sig": _hmac("s3cret", f"/dl/{token}/{id}:{exp}")[:32]}))`)
  assert.equal(await verifyLink('s3cret', token, id, exp, sig), true)
  assert.equal(await verifyLink('wrong', token, id, exp, sig), false)
  assert.equal(await verifyLink('s3cret', token + 'x', id, exp, sig), false)
  assert.equal(await verifyLink('s3cret', token, id, String(Number(exp) + 1), sig), false)
  assert.equal(await verifyLink('s3cret', token, id, null, sig), false)
})

test('rejects expired links', async () => {
  const { exp, sig } = py(`
exp = int(time.time()) - 5
print(json.dumps({"exp": str(exp), "sig": _hmac("k", f"/dl/t/i:{exp}")[:32]}))`)
  assert.equal(await verifyLink('k', 't', 'i', exp, sig), false)
})

test('signs Worker -> app requests the way the app verifies them', async () => {
  const body = '{"usage":{"t":5}}'
  const h = await signRequest('k', 'POST', '/api/cf/usage', body, 1700000000)
  const expected = py(`print(json.dumps(_hmac("k", "1700000000\\nPOST /api/cf/usage\\n" + ${JSON.stringify(body)})))`)
  assert.equal(h['x-cf-time'], '1700000000')
  assert.equal(h['x-cf-sig'], expected)
})

test('verifies the app -> Worker /api/sync call', async () => {
  const { ts, sig } = py(`
ts = str(int(time.time())); print(json.dumps({"ts": ts, "sig": _hmac("k", f"{ts}\\nPOST /api/sync\\n{{}}")}))`)
  assert.equal(await verifyRequest('k', 'POST', '/api/sync', '{}', ts, sig), true)
  assert.equal(await verifyRequest('k', 'POST', '/api/sync', '{} ', ts, sig), false)
  assert.equal(await verifyRequest('k', 'POST', '/api/sync', '{}', String(Number(ts) - 1000), sig), false)
})
