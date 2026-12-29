import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CodexUsageFetcher, readCodexAccessToken } from './codexUsage'
import type { FetchLike } from './rateLimitFetcher'

const BODY = {
  rate_limit: {
    primary_window: { used_percent: 12, reset_at: 1788521543 },
    secondary_window: { used_percent: 35, reset_at: 1788757106 }
  }
}

let dir = ''
let asked: { url: string; headers: Record<string, string> }[] = []
const answering =
  (status: number, headers: Record<string, string> = {}): FetchLike =>
  async (url, init) => {
    asked.push({ url, headers: init.headers })
    return { status, ok: status === 200, headers: { get: (n) => headers[n] ?? null }, json: async () => BODY }
  }
const signedIn = (): Promise<void> => fs.writeFile(path.join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'tok-1' } }))

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-codex-usage-'))
  asked = []
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}))

describe('CodexUsageFetcher', () => {
  it('asks with the account’s own token and no other header, and answers the two windows', async () => {
    await signedIn()
    const u = await new CodexUsageFetcher(undefined, answering(200)).get(dir)
    expect(u).toMatchObject({ status: 'ok', session: { usedPercent: 12 }, weekly: { usedPercent: 35 } })
    expect(asked).toEqual([{ url: 'https://chatgpt.com/backend-api/wham/usage', headers: { Authorization: 'Bearer tok-1' } }])
    expect(JSON.stringify(u)).not.toContain('tok-1')
  })
  it('asks nothing for an account that is not signed in', async () => {
    expect(await readCodexAccessToken(dir)).toBeNull()
    expect((await new CodexUsageFetcher(undefined, answering(200)).get(dir)).status).toBe('unavailable')
    expect(asked).toEqual([])
  })
  it('asks once in five minutes, and backs off for as long as a 429 says', async () => {
    await signedIn()
    let now = 0
    const ok = new CodexUsageFetcher(() => now, answering(200))
    await ok.get(dir)
    now += 4 * 60_000
    await ok.get(dir)
    expect(asked).toHaveLength(1)
    now += 61_000
    await ok.get(dir)
    expect(asked).toHaveLength(2)

    asked = []
    const limited = new CodexUsageFetcher(() => now, answering(429, { 'retry-after': '600' }))
    expect((await limited.get(dir)).status).toBe('error')
    now += 9 * 60_000
    await limited.get(dir)
    expect(asked).toHaveLength(1)
  })
})
