// Estimates the CPU a Worker spends per MiB streamed from Telegram, using the same WASM crypto the Worker uses.
// Each 512 KB part Telegram sends is: AES-CTR (transport obfuscation) -> AES-IGE decrypt -> SHA-256 (msg_key check).
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { initSync, ige256Decrypt, sha256, createCtr256, ctr256, freeCtr256 } from '@mtcute/wasm'

const require = createRequire(import.meta.url)
const wasmPath = require.resolve('@mtcute/wasm/mtcute-simd.wasm')
initSync(new WebAssembly.Module(readFileSync(wasmPath)))

const PART = 512 * 1024 + 64 // a 512 KB file part plus MTProto headers and padding (multiple of 16)
const data = new Uint8Array(PART)
for (let i = 0; i < data.length; i++) data[i] = (i * 2654435761) >>> 24
const key = new Uint8Array(32).fill(7)
const iv = new Uint8Array(32).fill(9)
const ctx = createCtr256(key, iv.subarray(0, 16))

function onePart() {
  const transport = ctr256(ctx, data) // obfuscated transport layer
  const plain = ige256Decrypt(transport, key, iv) // MTProto 2.0 message decryption
  sha256(plain) // msg_key verification
  return plain
}

for (let i = 0; i < 20; i++) onePart()
const N = 200
const t0 = process.cpuUsage()
const w0 = performance.now()
for (let i = 0; i < N; i++) onePart()
const cpu = process.cpuUsage(t0)
const wall = performance.now() - w0
freeCtr256(ctx)

const msPerMiB = ((cpu.user + cpu.system) / 1000) / (N / 2)
console.log(`CPU per MiB streamed: ${msPerMiB.toFixed(1)} ms (wall ${(wall / (N / 2)).toFixed(1)} ms)`)
for (const [label, mib] of [['700 MB movie', 700], ['2 GB movie', 2048], ['4 GB movie', 4096]]) {
  console.log(`  ${label}: ~${((msPerMiB * mib) / 1000).toFixed(0)} s of CPU`)
}
console.log(`Max MiB per request at 30 s CPU: ~${Math.floor(30000 / msPerMiB)}, at 300 s: ~${Math.floor(300000 / msPerMiB)}`)
console.log(`Max MiB per request at the Free plan's 10 ms: ~${(10 / msPerMiB).toFixed(2)}`)
