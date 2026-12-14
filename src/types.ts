import type { BotClient } from './bot'
import type { ConfigStore } from './config'

export interface Env {
  /** Public URL of your Telegram-Stremio app, e.g. https://stremio.example.com */
  ORIGIN_URL: string
  /** Shared secret, the same value as Settings -> Cloudflare Streaming -> Shared Secret in the app */
  SHARED_SECRET: string
  /** mtcute log level: 0 off, 1 errors, 2 warnings, 3 info, 4 debug */
  LOG_LEVEL?: string
  BOT: DurableObjectNamespace<BotClient>
  CONFIG: DurableObjectNamespace<ConfigStore>
}

/** What GET /api/cf/config on the app returns */
export interface TgConfig {
  api_id: number
  api_hash: string
  bots: string[]
  user_session: string
}

export interface StreamRequest {
  kind: 'bot' | 'user'
  /** Bot token, or the Pyrogram session string for the userbot */
  credential: string
  apiId: number
  apiHash: string
  clientIndex: number
  /** Durable Object name, reported to the app as the stream's "member" */
  member: string
  files: { chatId: number, msgId: number }[]
  zip: boolean
  method: 'GET' | 'HEAD'
  range: string | null
  /** The user's API token from the link (usage is counted per token) */
  token: string
  /** Encoded file id from the link (the app uses it to look up the title) */
  fileId: string
  urlName: string
  ip: string
  ua: string
}
