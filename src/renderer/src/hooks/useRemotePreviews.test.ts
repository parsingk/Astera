import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { previewMessage, type RemotePreviewForwards } from './useRemotePreviews'

describe('previewMessage', () => {
  const up = { forwardId: 'f1', local: 5173, state: { kind: 'up', blocked: false } } as const
  it('keeps each forward’s latest port and state', () => {
    let all: RemotePreviewForwards = {}
    all = previewMessage(all, { forwardId: 'f1', local: 5173, state: { kind: 'connecting' } })
    all = previewMessage(all, up)
    all = previewMessage(all, { forwardId: 'f2', local: 8081, state: { kind: 'failed', reason: 'ssh-auth' } })
    expect(all).toEqual({ f1: { local: 5173, state: { kind: 'up', blocked: false } }, f2: { local: 8081, state: { kind: 'failed', reason: 'ssh-auth' } } })
  })
  it('follows a forward to another local port', () => {
    const all = previewMessage(previewMessage({}, up), { ...up, local: 5174, state: { kind: 'dropped' } })
    expect(all.f1).toEqual({ local: 5174, state: { kind: 'dropped' } })
  })
  it('is the same record when a message repeats what is known, so nothing redraws', () => {
    const all = previewMessage({}, up)
    expect(previewMessage(all, { ...up, state: { kind: 'up', blocked: false } })).toBe(all)
    expect(previewMessage(all, { ...up, state: { kind: 'up', blocked: true } })).not.toBe(all)
  })
})

describe('useRemotePreviews', () => {
  it('listens once, for the pushed channel main sends', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'useRemotePreviews.ts'), 'utf8')
    expect(src).toContain("useEffect(() => window.api.on('remote:preview', (m) => setAll((had) => previewMessage(had, m))), [])")
  })
})
