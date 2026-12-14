import { DurableObject } from 'cloudflare:workers'
import { signRequest } from './sign'
import type { Env, TgConfig } from './types'

const TTL = 10 * 60 * 1000

export function originUrl(env: Env, path: string): URL {
  return new URL(env.ORIGIN_URL.replace(/\/+$/, '') + path)
}

/** Calls a signed Worker -> app route */
export async function callOrigin(env: Env, method: 'GET' | 'POST', path: string, body = ''): Promise<Response> {
  const url = originUrl(env, path)
  const headers: Record<string, string> = await signRequest(env.SHARED_SECRET, method, url.pathname, body)
  if (method === 'POST') headers['content-type'] = 'application/json'
  return fetch(url, { method, headers, body: method === 'POST' ? body : undefined })
}

/**
 * One instance holds the Telegram config (API app, bot tokens, userbot session) fetched from the app.
 * It refetches every 10 minutes, or right away when the app calls POST /api/sync.
 */
export class ConfigStore extends DurableObject<Env> {
  private cached: { data: TgConfig, at: number } | null = null

  async get(): Promise<TgConfig> {
    if (this.cached && Date.now() - this.cached.at < TTL) return this.cached.data
    try {
      return await this.refresh()
    } catch (e) {
      // App unreachable: keep streaming with the last config we had
      const saved = this.cached?.data ?? (await this.ctx.storage.get<TgConfig>('config'))
      if (saved) {
        console.warn('[config] refresh failed, using saved config:', String(e))
        this.cached = { data: saved, at: Date.now() - TTL + 60_000 }
        return saved
      }
      throw e
    }
  }

  async refresh(): Promise<TgConfig> {
    const res = await callOrigin(this.env, 'GET', '/api/cf/config')
    if (!res.ok) throw new Error(`App returned HTTP ${res.status} for /api/cf/config: ${(await res.text()).slice(0, 200)}`)
    const raw = await res.json<TgConfig>()
    const data: TgConfig = {
      api_id: Number(raw.api_id),
      api_hash: String(raw.api_hash || ''),
      bots: (raw.bots || []).filter(Boolean).map(String),
      user_session: String(raw.user_session || ''),
    }
    this.cached = { data, at: Date.now() }
    await this.ctx.storage.put('config', data)
    return data
  }
}
