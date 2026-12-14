// MTProto over a plain TCP socket (cloudflare:sockets), with the obfuscated intermediate codec
// that Telegram's own clients use on port 443.
import { connect } from 'cloudflare:sockets'
import { ConnectionClosedError } from '@fuman/net'
import { IntermediatePacketCodec, ObfuscatedPacketCodec } from '@mtcute/core'
import type { IPacketCodec, ITelegramConnection, TelegramTransport } from '@mtcute/core'
import type { BasicDcOption } from '@mtcute/core/utils.js'

class SocketConnection implements ITelegramConnection {
  readonly localAddress = null
  readonly remoteAddress: { address: string, port: number }
  private reader: ReadableStreamDefaultReader<Uint8Array>
  private writer: WritableStreamDefaultWriter<Uint8Array>
  private leftover: Uint8Array | null = null
  private closed = false

  constructor(private socket: Socket, address: string, port: number) {
    this.remoteAddress = { address, port }
    this.reader = socket.readable.getReader()
    this.writer = socket.writable.getWriter()
  }

  // Like fuman's own connections, a closed socket throws instead of returning 0, so mtcute
  // reconnects rather than spinning on an empty read
  async read(into: Uint8Array): Promise<number> {
    if (this.closed) throw new ConnectionClosedError()
    let chunk = this.leftover
    this.leftover = null
    while (!chunk || chunk.length === 0) {
      const { value, done } = await this.reader.read()
      if (done) {
        this.close()
        throw new ConnectionClosedError('by server')
      }
      chunk = value
    }
    const n = Math.min(into.length, chunk.length)
    into.set(chunk.subarray(0, n))
    if (n < chunk.length) this.leftover = chunk.subarray(n)
    return n
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (this.closed) throw new Error('Connection closed')
    await this.writer.write(bytes)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.reader.cancel().catch(() => {})
    this.writer.close().catch(() => {})
    this.socket.close().catch(() => {})
  }
}

export class CloudflareTcpTransport implements TelegramTransport {
  async connect(dc: BasicDcOption, abortSignal: AbortSignal): Promise<ITelegramConnection> {
    const socket = connect({ hostname: dc.ipAddress, port: dc.port }, { allowHalfOpen: false })
    const onAbort = () => socket.close().catch(() => {})
    abortSignal.addEventListener('abort', onAbort, { once: true })
    try {
      await socket.opened
    } finally {
      abortSignal.removeEventListener('abort', onAbort)
    }
    if (abortSignal.aborted) throw abortSignal.reason ?? new Error('Aborted')
    return new SocketConnection(socket, dc.ipAddress, dc.port)
  }

  packetCodec(): IPacketCodec {
    return new ObfuscatedPacketCodec(new IntermediatePacketCodec())
  }
}
