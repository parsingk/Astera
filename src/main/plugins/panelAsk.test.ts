import { describe, it, expect } from 'vitest'
import { createPanelAsker, type PanelAsk } from './panelAsk'

const ORIGIN: PanelAsk = { kind: 'origin', pluginName: 'HTTP', origin: 'https://a.com', place: 'public', need: 'read' }

describe('asking the person for a panel', () => {
  it('answers the ask by its id', async () => {
    const sent: { id: string; ask: PanelAsk }[] = []
    let n = 0
    const a = createPanelAsker({
      send: (id, ask) => {
        sent.push({ id, ask })
        return true
      },
      token: () => `a${++n}`
    })
    const first = a.ask(ORIGIN)
    const second = a.ask({ kind: 'editorSave', path: '/p/x.mmd', text: 't' })
    expect(sent.map((s) => s.id)).toEqual(['a1', 'a2'])
    a.answer('a2', { editor: 'saved' })
    a.answer('a1', { origin: 'send' })
    expect(await first).toEqual({ origin: 'send' })
    expect(await second).toEqual({ editor: 'saved' })
    // An answer to an ask already answered changes nothing
    a.answer('a1', { origin: 'refuse' })
  })

  it('times out to null and tells the window the ask is gone', async () => {
    const gone: string[] = []
    const a = createPanelAsker({ send: () => true, token: () => 'x', timeoutMs: 20, gone: (id) => void gone.push(id) })
    expect(await a.ask(ORIGIN)).toBeNull()
    expect(gone).toEqual(['x'])
  })

  it('answers null when no window takes it', async () => {
    const a = createPanelAsker({ send: () => false, token: () => 'x' })
    expect(await a.ask(ORIGIN)).toBeNull()
  })

  it('drops a malformed answer', async () => {
    let n = 0
    const a = createPanelAsker({ send: () => true, token: () => `m${++n}` })
    const cases: [PanelAsk, unknown][] = [
      [ORIGIN, { origin: 'maybe' }],
      [ORIGIN, { editor: 'saved' }],
      [{ kind: 'secret', pluginName: 'H', name: 't', label: 'Token', origins: ['https://a.com'] }, { secret: { value: 7, origins: [] } }],
      [{ kind: 'pick', pluginName: 'H', panelTitle: 'P', root: '/p', extensions: [] }, { path: 3 }],
      [{ kind: 'editorSave', path: '/p', text: '' }, { editor: 'gone' }]
    ]
    for (const [ask, answer] of cases) {
      const p = a.ask(ask)
      a.answer(`m${n}`, answer)
      expect(await p, JSON.stringify(answer)).toBeNull()
    }
    const ok = a.ask({ kind: 'secret', pluginName: 'H', name: 't', label: 'Token', origins: ['https://a.com'] })
    a.answer(`m${n}`, { secret: { value: 'v', origins: ['https://a.com'] } })
    expect(await ok).toEqual({ secret: { value: 'v', origins: ['https://a.com'] } })
    const cancelled = a.ask({ kind: 'create', pluginName: 'H', panelTitle: 'P', root: '/p', suggestedName: 'a.mmd', extensions: ['mmd'] })
    a.answer(`m${n}`, { path: null })
    expect(await cancelled).toEqual({ path: null })
  })
})
