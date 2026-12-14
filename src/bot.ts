import { DurableObject } from 'cloudflare:workers'
import { MemoryStorage } from '@mtcute/core'
import { TelegramClient } from '@mtcute/core/client.js'
import { convertFromPyrogramSession } from '@mtcute/convert'
import { CloudflareTcpTransport } from './transport'
import { WorkerCryptoProvider } from './crypto'
import { WorkerPlatform } from './platform'
import { callOrigin } from './config'
import { RangeError416, guessMime, parseRange, streamHeaders } from './range'
import { resolveZipEntry } from './zip'
import { sliceChunks, splitAcrossParts } from './slice'
import type { Env, StreamRequest } from './types'

/** Telegram's largest download part (512 KB). Offsets are aligned to it. */
const PART = 512 * 1024
const REPORT_EVERY = 15_000
const IDLE_SHUTDOWN = 10 * 60_000
const FILE_CACHE_TTL = 30 * 60_000
const USERBOT_CLIENT_INDEX = -1
const LOGIN_TIMEOUT = 45_000

interface FileInfo {
  media: any // mtcute RawDocument (a FileLocation)
  size: number
  name: string | null
  mime: string | null
  at: number
}

interface LiveStream {
  id: string
  token: string
  file: string
  name: string
  msg: number
  chat: number
  bytes: number
  since: number
  last: number
  ip: string
}

/** A stream can't be served by this bot (not in the channel, message gone...). The Worker tries another bot. */
export class NotAccessible extends Error {}

/**
 * One Durable Object per Telegram bot (or for the userbot). It keeps one logged-in MTProto client,
 * serves byte ranges of files to the Worker, and reports live streams and usage to the app.
 */
export class BotClient extends DurableObject<Env> {
  private client: TelegramClient | null = null
  private starting: Promise<TelegramClient> | null = null
  private credential = ''
  private kind: 'bot' | 'user' = 'bot'
  private clientIndex = 0
  private files = new Map<string, FileInfo>()
  private live = new Map<string, LiveStream>()
  private usage = new Map<string, number>()
  private starts: { token: string, ip: string, ua: string }[] = []
  private dirty = false
  private lastActivity = Date.now()
  private dcId: number | null = null
  private member = ''

  // ---------- Telegram client ----------

  private async getClient(req: StreamRequest): Promise<TelegramClient> {
    if (this.client && this.credential === req.credential) return this.client
    if (this.starting && this.credential === req.credential) return this.starting
    if (this.client) await this.shutdown()
    this.credential = req.credential
    this.kind = req.kind
    this.clientIndex = req.kind === 'user' ? USERBOT_CLIENT_INDEX : req.clientIndex
    this.starting = this.startClient(req).finally(() => { this.starting = null })
    return this.starting
  }

  private async startClient(req: StreamRequest): Promise<TelegramClient> {
    const level = Number(this.env.LOG_LEVEL ?? 2)
    const client = new TelegramClient({
      apiId: req.apiId,
      apiHash: req.apiHash,
      storage: new MemoryStorage(),
      transport: new CloudflareTcpTransport(),
      crypto: new WorkerCryptoProvider(),
      platform: new WorkerPlatform(level),
      logLevel: level,
      disableUpdates: true,
      network: {
        // Keep socket count low: Workers allow 6 open connections per request
        connectionCount: kind => (kind === 'download' ? 2 : 1),
      },
    })

    // Sessions are saved per credential, so a changed token or userbot never reuses an old login
    const storeKey = `session:${await sha256Hex(req.credential)}`
    const saved = await this.ctx.storage.get<string>(storeKey)
    try {
      await withTimeout(this.login(client, req, saved), LOGIN_TIMEOUT, 'Telegram login timed out')
    } catch (e) {
      await client.destroy().catch(() => {})
      // Forget a saved login only when Telegram says it's dead, not on network trouble
      if (saved && /AUTH_KEY|SESSION_REVOKED|SESSION_EXPIRED|ACCESS_TOKEN/.test(errText(e))) await this.ctx.storage.delete(storeKey)
      throw e
    }
    await this.ctx.storage.put(storeKey, await client.exportSession())
    this.dcId = await client.getPrimaryDcId().catch(() => null)
    this.client = client
    return client
  }

  private async login(client: TelegramClient, req: StreamRequest, saved: string | undefined): Promise<void> {
    if (saved) {
      await client.importSession(saved)
      await client.start({ botToken: req.kind === 'bot' ? req.credential : undefined })
    } else if (req.kind === 'bot') {
      await client.start({ botToken: req.credential })
    } else {
      // The app hands over its Pyrogram session string; mtcute converts it
      await client.importSession(convertFromPyrogramSession(req.credential))
      await client.start({})
    }
  }

  private async shutdown(): Promise<void> {
    const c = this.client
    this.client = null
    this.files.clear()
    if (c) await c.destroy().catch(() => {})
  }

  private async fileInfo(client: TelegramClient, chatId: number, msgId: number, fresh = false): Promise<FileInfo> {
    const key = `${chatId}:${msgId}`
    const hit = this.files.get(key)
    if (hit && !fresh && Date.now() - hit.at < FILE_CACHE_TTL) return hit
    let msg
    try {
      ;[msg] = await client.getMessages(chatId, [msgId])
    } catch (e) {
      throw new NotAccessible(`Cannot read message ${msgId} in ${chatId}: ${errText(e)}`)
    }
    const media: any = msg?.media
    if (!media || typeof media.fileSize !== 'number' || !('location' in media)) {
      throw new NotAccessible(`Message ${msgId} in ${chatId} has no file`)
    }
    const info: FileInfo = { media, size: media.fileSize, name: media.fileName ?? null, mime: media.mimeType ?? null, at: Date.now() }
    this.files.set(key, info)
    if (this.files.size > 500) this.files.delete(this.files.keys().next().value!)
    return info
  }

  // ---------- reading bytes ----------

  /** Yields bytes [start, end] of one Telegram file */
  private async *readFile(client: TelegramClient, ref: { chatId: number, msgId: number }, start: number, end: number, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    let info = await this.fileInfo(client, ref.chatId, ref.msgId)
    let pos = start
    let retried = false
    while (pos <= end) {
      const offset = pos - (pos % PART)
      const ctrl = new AbortController()
      const onAbort = () => ctrl.abort()
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        const chunks = client.downloadAsIterable(info.media, {
          offset, fileSize: info.size, partSize: PART / 1024, abortSignal: ctrl.signal, stallTimeout: 60_000,
        })
        for await (const piece of sliceChunks(chunks, offset, pos, end)) {
          pos += piece.length
          yield piece
        }
        if (pos <= end) throw new Error(`File ended early at ${pos} of ${info.size}`)
      } catch (e) {
        if (signal.aborted) return
        // File references expire after a while: refetch the message once and carry on from where we stopped
        if (!retried && /FILE_REFERENCE/.test(errText(e))) {
          retried = true
          info = await this.fileInfo(client, ref.chatId, ref.msgId, true)
          continue
        }
        throw e
      } finally {
        signal.removeEventListener('abort', onAbort)
        ctrl.abort()
      }
    }
  }

  /** Yields bytes [start, end] of several files joined end to end (split uploads) */
  private async *readVirtual(client: TelegramClient, parts: { ref: { chatId: number, msgId: number }, size: number, at: number }[], start: number, end: number, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    for (const r of splitAcrossParts(parts.map(p => p.size), start, end)) {
      yield* this.readFile(client, parts[r.index].ref, r.start, r.end, signal)
    }
  }

  private async readBytes(client: TelegramClient, parts: Parameters<BotClient['readVirtual']>[1], start: number, length: number): Promise<Uint8Array> {
    const out = new Uint8Array(length)
    let n = 0
    const ctrl = new AbortController()
    for await (const chunk of this.readVirtual(client, parts, start, start + length - 1, ctrl.signal)) {
      out.set(chunk, n)
      n += chunk.length
    }
    return out.subarray(0, n)
  }

  // ---------- RPC from the Worker ----------

  async stream(req: StreamRequest): Promise<Response> {
    this.lastActivity = Date.now()
    this.member = req.member
    await this.ensureAlarm(IDLE_SHUTDOWN)
    let client: TelegramClient
    try {
      client = await this.getClient(req)
    } catch (e) {
      return retryable(503, `Telegram login failed: ${errText(e)}`)
    }

    let parts: { ref: { chatId: number, msgId: number }, size: number, at: number, info: FileInfo }[] = []
    try {
      let at = 0
      for (const ref of req.files) {
        const info = await this.fileInfo(client, ref.chatId, ref.msgId)
        parts.push({ ref, size: info.size, at, info })
        at += info.size
      }
    } catch (e) {
      if (e instanceof NotAccessible) return retryable(404, e.message)
      return retryable(502, errText(e))
    }
    const total = parts.reduce((s, p) => s + p.size, 0)
    if (!parts.length || total <= 0) return retryable(404, 'File not found')

    // Where the playable bytes sit inside the joined file (only differs for zips)
    let base = 0
    let size = total
    let name = parts[0].info.name || `${crypto.randomUUID().slice(0, 8)}.bin`
    let mime = parts[0].info.mime || guessMime(name) || 'application/octet-stream'
    if (!name.includes('.') && mime.includes('/')) name = `${name}.${mime.split('/')[1]}`

    if (req.zip) {
      const entry = await resolveZipEntry((s, l) => this.readBytes(client, parts, s, l), total)
      if (!entry) return plain(415, 'Unreadable or incomplete split archive')
      if (entry.method !== 0) return plain(415, 'This archive is compressed; only stored (uncompressed) ZIP archives can be seek-streamed.')
      if (entry.size <= 0 || entry.dataOffset + entry.size > total) return plain(415, 'Split archive has an unexpected layout')
      base = entry.dataOffset
      size = entry.size
      name = entry.name.split('/').pop() || decodeURIComponentSafe(req.urlName) || 'video.mkv'
      mime = guessMime(name) || 'video/x-matroska'
    }

    let start: number, end: number
    try {
      ;({ start, end } = parseRange(req.range, size))
    } catch (e) {
      if (e instanceof RangeError416) {
        return new Response('Requested Range Not Satisfiable', { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
      }
      throw e
    }
    const headers = streamHeaders(mime, name, start, end, size, !!req.range)
    const status = req.range ? 206 : 200
    if (req.method === 'HEAD') return new Response(null, { status, headers })

    // Live stream bookkeeping for the app's dashboard and per-token limits
    this.starts.push({ token: req.token, ip: req.ip, ua: req.ua })
    const now = Date.now()
    const live: LiveStream = {
      id: crypto.randomUUID().replace(/-/g, '').slice(0, 16),
      token: req.token, file: req.fileId, name, msg: req.files[0].msgId, chat: req.files[0].chatId,
      bytes: 0, since: now, last: now, ip: req.ip,
    }
    this.live.set(live.id, live)
    this.dirty = true
    await this.ensureAlarm(REPORT_EVERY)

    const abort = new AbortController()
    const iter = this.readVirtual(client, parts, base + start, base + end, abort.signal)
    const finish = () => {
      if (this.live.delete(live.id)) this.dirty = true
      this.lastActivity = Date.now()
    }
    const body = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        try {
          const { value, done } = await iter.next()
          if (done) {
            finish()
            controller.close()
            return
          }
          live.bytes += value.length
          live.last = Date.now()
          this.usage.set(req.token, (this.usage.get(req.token) ?? 0) + value.length)
          controller.enqueue(value)
        } catch (e) {
          console.error('[stream] read failed:', errText(e))
          finish()
          abort.abort()
          controller.error(e)
        }
      },
      cancel: () => {
        finish()
        abort.abort()
        iter.return(undefined).catch(() => {})
      },
    }, { highWaterMark: 0 })
    return new Response(body, { status, headers })
  }

  // ---------- reporting ----------

  private async ensureAlarm(inMs: number): Promise<void> {
    const at = await this.ctx.storage.getAlarm()
    const want = Date.now() + inMs
    if (at === null || at > want) await this.ctx.storage.setAlarm(want)
  }

  async alarm(): Promise<void> {
    if (this.dirty || this.live.size || this.usage.size || this.starts.length) {
      await this.report().catch(e => console.error('[report] failed:', errText(e)))
    }
    if (this.live.size) {
      await this.ctx.storage.setAlarm(Date.now() + REPORT_EVERY)
      return
    }
    const idleFor = Date.now() - this.lastActivity
    if (idleFor >= IDLE_SHUTDOWN) {
      // Nothing playing for a while: log off so the object can sleep (and stop costing duration)
      await this.shutdown()
      return
    }
    await this.ctx.storage.setAlarm(Date.now() + Math.min(REPORT_EVERY * 4, IDLE_SHUTDOWN - idleFor))
  }

  private async report(): Promise<void> {
    const usage = Object.fromEntries(this.usage)
    const starts = this.starts
    const streams = [...this.live.values()].map(s => ({ ...s }))
    this.usage = new Map()
    this.starts = []
    this.dirty = false
    const body = JSON.stringify({
      usage, starts, streams,
      member: this.member || this.ctx.id.toString(),
      client_index: this.clientIndex,
      dc: this.dcId,
    })
    const res = await callOrigin(this.env, 'POST', '/api/cf/usage', body)
    if (!res.ok) {
      // Put the counts back so they go out with the next report
      for (const [t, n] of Object.entries(usage)) this.usage.set(t, (this.usage.get(t) ?? 0) + (n as number))
      this.starts.unshift(...starts)
      this.dirty = true
      throw new Error(`App returned HTTP ${res.status} for /api/cf/usage`)
    }
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>
  return Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(message)), ms) })]).finally(() => clearTimeout(t))
}

function retryable(status: number, message: string): Response {
  return new Response(message, { status, headers: { 'x-try-next-bot': '1', 'content-type': 'text/plain' } })
}

function plain(status: number, message: string): Response {
  return new Response(message, { status, headers: { 'content-type': 'text/plain', 'Access-Control-Allow-Origin': '*' } })
}

function errText(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e)
}

function decodeURIComponentSafe(s: string): string {
  try { return decodeURIComponent(s) } catch { return s }
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32)
}
