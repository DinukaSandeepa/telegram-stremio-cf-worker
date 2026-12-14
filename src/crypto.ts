// mtcute crypto for Workers: AES-IGE, AES-CTR, SHA and zlib run in mtcute's WASM module,
// which is bundled as a precompiled WebAssembly.Module (Workers can't compile WASM at runtime).
import { BaseCryptoProvider } from '@mtcute/core/utils.js'
import {
  createCtr256, ctr256, deflateMaxSize, freeCtr256, gunzip, ige256Decrypt, ige256Encrypt, inflate, initSync, sha1, sha256,
} from '@mtcute/wasm'
// @ts-expect-error wrangler turns .wasm imports into WebAssembly.Module
import wasmModule from '@mtcute/wasm/mtcute-simd.wasm'

let ready = false
export function initWasm(): void {
  if (ready) return
  initSync(wasmModule as WebAssembly.Module)
  ready = true
}

const SUBTLE: Record<string, string> = { sha256: 'SHA-256', sha1: 'SHA-1', sha512: 'SHA-512' }

export class WorkerCryptoProvider extends BaseCryptoProvider {
  async initialize(): Promise<void> { initWasm() }
  sha1(data: Uint8Array): Uint8Array { return sha1(data) }
  sha256(data: Uint8Array): Uint8Array { return sha256(data) }
  createAesCtr(key: Uint8Array, iv: Uint8Array) {
    const ctx = createCtr256(key, iv)
    return { process: (data: Uint8Array) => ctr256(ctx, data), close: () => freeCtr256(ctx) }
  }
  createAesIge(key: Uint8Array, iv: Uint8Array) {
    return { encrypt: (d: Uint8Array) => ige256Encrypt(d, key, iv), decrypt: (d: Uint8Array) => ige256Decrypt(d, key, iv) }
  }
  gzip(data: Uint8Array, maxSize: number) { return deflateMaxSize(data, maxSize) }
  gunzip(data: Uint8Array) { return gunzip(data) }
  inflate(data: Uint8Array, maxSize: number) { return inflate(data, maxSize) }
  async pbkdf2(password: Uint8Array, salt: Uint8Array, iterations: number, keylen?: number, algo?: string): Promise<Uint8Array> {
    const km = await crypto.subtle.importKey('raw', password, 'PBKDF2', false, ['deriveBits'])
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: algo ? SUBTLE[algo] : 'SHA-512' }, km, (keylen || 64) * 8)
    return new Uint8Array(bits)
  }
  async hmacSha256(data: Uint8Array, key: Uint8Array): Promise<Uint8Array> {
    const km = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: { name: 'SHA-256' } }, false, ['sign'])
    return new Uint8Array(await crypto.subtle.sign({ name: 'HMAC' }, km, data))
  }
  randomFill(buf: Uint8Array): void {
    for (let i = 0; i < buf.length; i += 65536) crypto.getRandomValues(buf.subarray(i, i + 65536))
  }
}
