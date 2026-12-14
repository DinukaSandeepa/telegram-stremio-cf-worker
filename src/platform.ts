import type { ICorePlatform } from '@mtcute/core'

const LEVELS = ['', 'ERR', 'WRN', 'INF', 'DBG', 'VRB']

export class WorkerPlatform implements ICorePlatform {
  constructor(private level: number) {}
  beforeExit(): () => void { return () => {} }
  log(_color: number, level: number, tag: string, fmt: string, args: unknown[]): void {
    let i = 0
    const text = fmt.replace(/%[a-zA-Z]/g, () => {
      const v = args[i++]
      return typeof v === 'object' ? safeJson(v) : String(v)
    })
    const line = `[${LEVELS[level] ?? level}] [${tag}] ${text}`
    if (level <= 1) console.error(line)
    else if (level === 2) console.warn(line)
    else console.log(line)
  }
  getDefaultLogLevel(): number { return this.level }
  getDeviceModel(): string { return 'Cloudflare Worker' }
}

function safeJson(v: unknown): string {
  try { return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)) } catch { return String(v) }
}
