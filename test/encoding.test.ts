import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeId, fileRefs } from '../src/encoding.ts'
import { py } from './helpers.ts'

const payloads = [
  { chat_id: 1234567890, msg_id: 42 },
  { parts: [{ chat_id: 1234567890, msg_id: 1 }, { chat_id: 1234567890, msg_id: 2 }] },
  { parts: [{ chat_id: 1234567890, msg_id: 1 }], zip: true },
  { global: true, chat_id: -1001987654321, msg_id: 99, title: 'Movie ✓ (2024).mkv', size: '1.2 GB' },
  { global: true, parts: [{ chat_id: -1001987654321, msg_id: 5 }, { chat_id: -1001987654321, msg_id: 6 }] },
]

test('decodes ids produced by the app', async () => {
  const ids: string[] = py(`print(json.dumps([encode_string(p) for p in json.loads(sys.argv[1])]))`, JSON.stringify(payloads))
  for (let i = 0; i < payloads.length; i++) assert.deepEqual(await decodeId(ids[i]), payloads[i])
})

test('maps ids to Telegram chat and message ids like the app does', () => {
  assert.deepEqual(fileRefs(payloads[0]), [{ chatId: -1001234567890, msgId: 42 }])
  assert.deepEqual(fileRefs(payloads[1]), [{ chatId: -1001234567890, msgId: 1 }, { chatId: -1001234567890, msgId: 2 }])
  assert.deepEqual(fileRefs(payloads[3]), [{ chatId: -1001987654321, msgId: 99 }])
  assert.deepEqual(fileRefs(payloads[4]).map(r => r.chatId), [-1001987654321, -1001987654321])
})

test('rejects garbage ids', async () => {
  await assert.rejects(decodeId('not-base62!'))
  await assert.rejects(decodeId('abc'))
})
