import { decodeId, fileRefs } from './encoding'
import { verifyLink, verifyRequest } from './sign'
import { sha256Hex } from './bot'
import type { Env, StreamRequest, TgConfig } from './types'

export { BotClient } from './bot'
export { ConfigStore } from './config'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
}

// Config is cached per isolate for a minute; the ConfigStore object keeps it for 10 minutes
let cfgCache: { data: TgConfig, at: number } | null = null
const ISOLATE_CFG_TTL = 60_000

async function getConfig(env: Env, force = false): Promise<TgConfig> {
  if (!force && cfgCache && Date.now() - cfgCache.at < ISOLATE_CFG_TTL) return cfgCache.data
  const store = env.CONFIG.get(env.CONFIG.idFromName('config'))
  const data = force ? await store.refresh() : await store.get()
  cfgCache = { data, at: Date.now() }
  return data
}

function text(status: number, body: string, extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...CORS, ...extra } })
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (!env.ORIGIN_URL || !env.SHARED_SECRET) return text(500, 'Worker is not configured: set ORIGIN_URL and SHARED_SECRET')

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })

    if (url.pathname === '/' || url.pathname === '/health') {
      return text(200, 'Telegram-Stremio Cloudflare streaming Worker is running')
    }

    // The app asks us to reload bot tokens / userbot session now
    if (url.pathname === '/api/sync' && request.method === 'POST') {
      const body = await request.text()
      const ok = await verifyRequest(env.SHARED_SECRET, 'POST', url.pathname, body, request.headers.get('x-cf-time'), request.headers.get('x-cf-sig'))
      if (!ok) return text(401, 'Bad signature')
      try {
        const cfg = await getConfig(env, true)
        return Response.json({ ok: true, bots: cfg.bots.length, userbot: !!cfg.user_session })
      } catch (e) {
        return text(502, `Could not load config from the app: ${String(e)}`)
      }
    }

    const m = url.pathname.match(/^\/dl\/([^/]+)\/([^/]+)\/(.*)$/)
    if (m && (request.method === 'GET' || request.method === 'HEAD')) {
      return handleStream(request, env, url, decodeURIComponent(m[1]), m[2], m[3])
    }
    return text(404, 'Not found')
  },
} satisfies ExportedHandler<Env>

async function handleStream(request: Request, env: Env, url: URL, token: string, fileId: string, name: string): Promise<Response> {
  if (!(await verifyLink(env.SHARED_SECRET, token, fileId, url.searchParams.get('e'), url.searchParams.get('s')))) {
    return text(403, 'Link expired or invalid')
  }

  let decoded
  let files
  try {
    decoded = await decodeId(fileId)
    files = fileRefs(decoded)
  } catch {
    return text(400, 'Bad file id')
  }

  let cfg: TgConfig
  try {
    cfg = await getConfig(env)
  } catch (e) {
    return text(502, `Could not load config from the app: ${String(e)}`)
  }
  if (!cfg.api_id || !cfg.api_hash) return text(502, 'The app sent no API_ID / API_HASH')

  const base = {
    apiId: cfg.api_id,
    apiHash: cfg.api_hash,
    files,
    zip: !!decoded.zip,
    method: request.method as 'GET' | 'HEAD',
    range: request.headers.get('range'),
    token,
    fileId,
    urlName: name,
    ip: request.headers.get('cf-connecting-ip') || '',
    ua: request.headers.get('user-agent') || '',
  }

  // Global Search files stream through the userbot; everything else through the bot pool
  let candidates: { kind: 'bot' | 'user', credential: string, clientIndex: number }[]
  if (decoded.global) {
    if (!cfg.user_session) return text(503, 'Global Search streaming is unavailable (no Userbot configured)')
    candidates = [{ kind: 'user', credential: cfg.user_session, clientIndex: -1 }]
  } else {
    if (!cfg.bots.length) return text(503, 'The app sent no bot tokens')
    // Start at a random bot so load spreads, then fall back through the others
    const first = Math.floor(Math.random() * cfg.bots.length)
    candidates = cfg.bots.map((_, i) => {
      const idx = (first + i) % cfg.bots.length
      return { kind: 'bot' as const, credential: cfg.bots[idx], clientIndex: idx }
    }).slice(0, 3)
  }

  let last: Response | null = null
  for (const c of candidates) {
    const member = `${c.kind}-${await sha256Hex(c.credential)}`.slice(0, 21)
    const stub = env.BOT.get(env.BOT.idFromName(member))
    const req: StreamRequest = { ...base, ...c, member }
    try {
      const res = await stub.stream(req)
      if (!res.headers.get('x-try-next-bot')) return res
      last = res
      console.warn(`[stream] ${member} could not serve: ${await res.clone().text()}`)
    } catch (e) {
      console.error(`[stream] ${member} failed:`, String(e))
      last = text(502, `Streaming failed: ${String(e)}`)
    }
  }
  const body = last ? await last.text() : 'No bot could serve this file'
  return text(last?.status ?? 502, body)
}
