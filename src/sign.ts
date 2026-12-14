// HMAC helpers. These must match Backend/helper/cf_stream.py in Telegram-Stremio exactly.

const enc = new TextEncoder()
const keyCache = new Map<string, Promise<CryptoKey>>()

function hmacKey(secret: string): Promise<CryptoKey> {
  let key = keyCache.get(secret)
  if (!key) {
    key = crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    keyCache.set(secret, key)
  }
  return key
}

export async function hmacHex(secret: string, message: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(message))
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('')
}

// Constant-time compare of two hex strings
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

// A Cloudflare link is /dl/{token}/{id}/{name}?e={exp}&s={sig}, where
// sig = first 32 hex chars of HMAC(secret, "/dl/{token}/{id}:{exp}")
export async function verifyLink(secret: string, token: string, fileId: string, e: string | null, s: string | null, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!e || !s || !/^\d+$/.test(e)) return false
  if (Number(e) < nowSec) return false
  const expected = (await hmacHex(secret, `/dl/${token}/${fileId}:${e}`)).slice(0, 32)
  return safeEqual(expected, s.toLowerCase())
}

// Requests between the app and the Worker are signed as
// HMAC(secret, "{ts}\n{METHOD} {path}\n{body}") in the x-cf-sig header, with ts in x-cf-time
export async function signRequest(secret: string, method: string, path: string, body: string, ts = Math.floor(Date.now() / 1000)): Promise<Record<string, string>> {
  const t = String(ts)
  return { 'x-cf-time': t, 'x-cf-sig': await hmacHex(secret, `${t}\n${method} ${path}\n${body}`) }
}

export const REQUEST_MAX_AGE = 300

export async function verifyRequest(secret: string, method: string, path: string, body: string, ts: string | null, sig: string | null, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!secret || !ts || !sig || !/^\d+$/.test(ts)) return false
  if (Math.abs(nowSec - Number(ts)) > REQUEST_MAX_AGE) return false
  return safeEqual(await hmacHex(secret, `${ts}\n${method} ${path}\n${body}`), sig.toLowerCase())
}
