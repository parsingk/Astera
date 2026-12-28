// Remote workspace screens design §2.6: the palette on a server project takes its rows from the Runtime and names the
// project and the Runtime in its scope line.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
// What the server's Runtime answered, as the palette's hooks hand it over (their asking is tested in useServerQuickOpen.test)
const answer = vi.hoisted(() => ({ quick: {} as Record<string, unknown> }))
vi.mock('../hooks/useServerQuickOpen', () => ({ useServerQuickOpen: () => answer.quick }))
vi.mock('../hooks/useServerTextSearch', () => ({ useServerTextSearch: () => ({ matches: [], searching: false, unavailable: false, current: true }) }))

const quick = (o: Record<string, unknown> = {}) => ({ paths: ['src/a.ts'], indexing: false, unavailable: false, current: true, update: false, ...o })
const source = {} as never
const draw = async (server: unknown, initialQuery = 'a'): Promise<string> => {
  const { CommandPalette } = await import('./CommandPalette')
  return renderToStaticMarkup(
    React.createElement(CommandPalette, {
      entries: [],
      actionIds: [],
      onRun: () => {},
      onClose: () => {},
      initialQuery,
      projectRoot: null,
      onOpenFile: () => {},
      onOpenAt: () => {},
      restoreTo: null,
      server: server as never
    })
  )
}

describe('CommandPalette on a server project', () => {
  it('names the project and the Runtime in its scope line and lists the server paths', async () => {
    answer.quick = quick()
    const html = await draw({ label: 'repo · build-box', source, onOpen: () => {}, onOpenAt: () => {} })
    expect(html).toMatch(/palette-scope">quickOpen\.scope\{&quot;name&quot;:&quot;repo · build-box&quot;\}/)
    expect(html).toMatch(/palette-title">a\.ts</)
    expect(html).toMatch(/palette-detail">src</)
    expect(html).not.toContain('action.blocked.noProject')
  })
  it('says to update the Runtime in place of file rows when it cannot find by name', async () => {
    answer.quick = quick({ paths: [], update: true })
    const html = await draw({ label: 'repo · build-box', source, onOpen: () => {}, onOpenAt: () => {} })
    expect(html).toContain('workspace.server.quickOpen.update')
    expect(html).not.toContain('palette-row')
  })
})
