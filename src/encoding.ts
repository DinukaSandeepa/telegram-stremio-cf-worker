// Decodes the app's file ids: base62 -> zlib -> JSON (Backend/helper/encrypt.py)

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
const INDEX = new Map([...ALPHABET].map((c, i) => [c, BigInt(i)]))

export function base62Decode(data: string): Uint8Array {
  let num = 0n
  for (const ch of data) {
    const v = INDEX.get(ch)
    if (v === undefined) throw new Error('Invalid id')
    num = num * 62n + v
  }
  if (num === 0n) return new Uint8Array([0])
  let hex = num.toString(16)
  if (hex.length % 2) hex = '0' + hex
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

async function inflateZlib(data: Uint8Array): Promise<string> {
  // "deflate" in the Compression Streams API is the zlib format, which is what Python's zlib.compress writes
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'))
  return await new Response(stream).text()
}

export interface PartRef { chat_id: number | string, msg_id: number | string }

export interface DecodedId {
  chat_id?: number | string
  msg_id?: number | string
  parts?: PartRef[]
  zip?: boolean
  global?: boolean
  [k: string]: unknown
}

export async function decodeId(id: string): Promise<DecodedId> {
  if (id.length > 4096) throw new Error('Id too long')
  return JSON.parse(await inflateZlib(base62Decode(id)))
}

// Same chat id rules as the app: library ids are stored without the -100 prefix,
// Global Search ids are stored as full chat ids
export function fullChatId(raw: number | string, prefix100: boolean): number {
  const n = Number(raw)
  if (!Number.isSafeInteger(n)) throw new Error('Bad chat id')
  return prefix100 && n > 0 ? Number(`-100${n}`) : n
}

export interface FileRef { chatId: number, msgId: number }

// Turn a decoded id into the list of Telegram messages that make up the file
export function fileRefs(decoded: DecodedId): FileRef[] {
  const prefix100 = !decoded.global
  if (Array.isArray(decoded.parts) && decoded.parts.length) {
    return decoded.parts.map(p => ({ chatId: fullChatId(p.chat_id, prefix100), msgId: Number(p.msg_id) }))
  }
  if (decoded.msg_id === undefined || decoded.chat_id === undefined) throw new Error('Missing id')
  // Single library files always get -100 added (int(f"-100{chat_id}") in the app)
  const chatId = decoded.global ? Number(decoded.chat_id) : Number(`-100${decoded.chat_id}`)
  return [{ chatId, msgId: Number(decoded.msg_id) }]
}
