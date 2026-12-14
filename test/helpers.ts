import { execFileSync } from 'node:child_process'

// Runs Python with the same functions the app uses (copied from Backend/helper/cf_stream.py and encrypt.py)
const PRELUDE = `
import hashlib, hmac, json, sys, time, zlib, io, zipfile, base64
BASE62_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
def _hmac(secret, message):
    return hmac.new(secret.encode(), message.encode(), hashlib.sha256).hexdigest()
def base62_encode(data):
    num = int.from_bytes(data, 'big'); out = []
    while num:
        num, rem = divmod(num, 62); out.append(BASE62_ALPHABET[rem])
    return ''.join(reversed(out)) or '0'
def encode_string(data):
    return base62_encode(zlib.compress(json.dumps(data).encode(), level=zlib.Z_BEST_COMPRESSION))
`

export function py(code: string, ...args: string[]): any {
  const out = execFileSync('python3', ['-I', '-c', PRELUDE + code, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return JSON.parse(out)
}
