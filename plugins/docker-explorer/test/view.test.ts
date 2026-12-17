// What the Docker panel shows, as DOM-free rules (PE-04): the state filter and search, containers grouped by Compose
// project, the log it keeps (the last 5,000 lines), its view id, and the sentence for each problem and each run's end.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { text, view } = loadUi(['lib/text.js', 'lib/view.js'])
const t = text.translator('en')

const c = (name: string, state: string, project: string | null, image = 'redis:7') => ({ id: name.padEnd(12, '0'), name, image, state, status: '', ports: '', created: '', command: '', project, workingDir: null })
const ITEMS = [c('web-1', 'running', 'shop'), c('db-1', 'exited', 'shop', 'postgres:17'), c('lonely', 'created', null, 'ubuntu:24.04'), c('cache', 'paused', 'cart'), c('restarting', 'restarting', null)]

describe('the panel’s view', () => {
  it('filters by state and search', () => {
    const names = (o: { state: string; query: string }) => view.filterContainers(ITEMS, o).map((x: { name: string }) => x.name)
    expect([...view.STATES]).toEqual(['running', 'exited', 'paused', 'all'])
    expect(names({ state: 'all', query: '' })).toEqual(['web-1', 'db-1', 'lonely', 'cache', 'restarting'])
    expect(names({ state: 'running', query: '' })).toEqual(['web-1', 'restarting'])
    expect(names({ state: 'exited', query: '' })).toEqual(['db-1', 'lonely'])
    expect(names({ state: 'paused', query: '' })).toEqual(['cache'])
    expect(names({ state: 'all', query: 'POSTGRES' })).toEqual(['db-1'])
    expect(names({ state: 'all', query: 'shop' })).toEqual(['web-1', 'db-1'])
    expect(names({ state: 'running', query: 'db' })).toEqual([])
  })

  it('groups by Compose project, the ungrouped last', () => {
    const groups = view.groupByProject(ITEMS).map((g: { project: string | null; items: Array<{ name: string }> }) => [g.project, g.items.map((x) => x.name)])
    expect(groups).toEqual([
      ['cart', ['cache']],
      ['shop', ['web-1', 'db-1']],
      [null, ['lonely', 'restarting']]
    ])
    expect(view.groupByProject([])).toEqual([])
  })

  it('keeps the last 5,000 lines and a partial line', () => {
    let state = { lines: [] as string[], partial: '' }
    const all = Array.from({ length: 6000 }, (_, i) => `line ${i}\n`).join('') + 'half of the next'
    // Pieces that split lines anywhere, \r\n line ends among them
    for (let at = 0; at < all.length; at += 777) state = view.appendLog(state, all.slice(at, at + 777).replace('line 5999\n', 'line 5999\r\n'))
    expect(view.LOG_LINES_KEPT).toBe(5000)
    expect(state.lines.length).toBe(5000)
    expect(state.lines[0]).toBe('line 1000')
    expect(state.lines.at(-1)).toBe('line 5999')
    expect(state.partial).toBe('half of the next')
  })

  // Final review M2: a follow that never sends a line end (a progress bar redrawn with \r) must not grow without end
  it('keeps a line that never ends within 16 KiB', () => {
    let state = { lines: [] as string[], partial: '' }
    for (let i = 0; i < 100; i++) state = view.appendLog(state, `\r${'#'.repeat(1000)}`)
    expect(state.partial.length).toBeLessThanOrEqual(view.PARTIAL_MAX)
    expect(view.PARTIAL_MAX).toBe(16_384)
    expect(state.lines.length).toBeGreaterThan(0)
    expect(state.lines.join('').length + state.partial.length).toBe(100 * 1001)
  })

  it('makes a view id the server takes', () => {
    const id = view.newViewId((n: number) => Uint8Array.from({ length: n }, (_, i) => i * 17))
    expect(id).toMatch(/^[a-f0-9]{32}$/)
  })

  it('says each problem in words, never as its code', () => {
    const problems = ['bad-message', 'unknown-type', 'bad-input', 'elsewhere', 'no-plan', 'context-changed', 'not-found', 'daemon', 'permission', 'timeout', 'failed', 'cancelled', 'lease']
    for (const p of problems) {
      const s = view.problemSentence(t, { problem: p, detail: 'the detail', now: { name: 'default', endpoint: 'npipe:////./pipe/docker_engine' } }, 'pc')
      expect(s, p).not.toContain('problem.')
      expect(s, p).not.toMatch(/\{[a-z]+\}/i)
    }
    expect(view.problemSentence(t, { problem: 'context-changed', now: { name: 'default', endpoint: 'npipe:////./pipe/docker_engine' } }, 'pc')).toContain('default')
    expect(view.problemSentence(t, { problem: 'failed', detail: 'No such container' }, 'pc')).toContain('No such container')
    // A problem the panel has no words for reads as a failure with its detail
    expect(view.problemSentence(t, { problem: 'weird', detail: 'odd' }, 'pc')).toBe(t('problem.failed', { detail: 'odd' }))
  })

  it('says how a run ended', () => {
    const cmd = 'docker --context desktop-linux stop abc'
    expect(view.runEndSentence(t, { code: 0 }, cmd)).toBe(t('runDone', { command: cmd }))
    expect(view.runEndSentence(t, { code: 1 }, cmd)).toBe(t('runFailed', { code: 1, command: cmd }))
    expect(view.runEndSentence(t, { code: null, failure: 'cancelled', detail: 'lease' }, cmd)).toBe(t('problem.lease'))
    expect(view.runEndSentence(t, { code: null, failure: 'cancelled' }, cmd)).toBe(t('problem.cancelled'))
    expect(view.runEndSentence(t, { code: null, failure: 'timeout' }, cmd)).toBe(t('problem.timeout'))
    expect(view.runEndSentence(t, { code: null, failure: 'spawn', detail: 'EACCES' }, cmd)).toBe(t('problem.failed', { detail: 'EACCES' }))
  })

  it('says what an action does to its target', () => {
    expect(view.effectSentence(t, 'down', 'shop')).toBe(t('effect.down', { target: 'shop' }))
    expect(view.effectSentence(t, 'down', 'shop')).toContain('shop')
  })
})

// Plugin results in tabs: the sidebar lists, and a container picked there opens in a tab of its own
describe('where the page is drawn', () => {
  const api = { context: 'desktop-linux', endpoint: 'npipe:////./pipe/docker', id: 'abc', name: 'shop-api-1' }
  const place = (ctx: unknown) => view.placeOf(ctx)

  it('reads the sidebar, a container’s tab, and the whole panel', () => {
    expect(place({ view: 'sidebar' })).toEqual({ view: 'side', container: null })
    expect(place({ view: 'tab', tab: { key: 'k', data: api } })).toEqual({ view: 'tab', container: { ...api, detail: 'inspect' } })
    expect(place({ view: 'tab', tab: { key: 'k', data: { ...api, detail: 'logs' } } }).container.detail).toBe('logs')
    expect(place({ view: 'tab', tab: { key: 'k', data: { ...api, detail: 'run' } } }).container.detail).toBe('inspect')
    // The panel's own tab, an older Astera, and a tab whose data cannot be read draw everything
    for (const ctx of [{ view: 'tab' }, {}, null, undefined, { view: 'tab', tab: { key: 'k', data: { ...api, name: '' } } }, { view: 'tab', tab: { key: 'k' } }]) expect(place(ctx), JSON.stringify(ctx)).toEqual({ view: 'both', container: null })
  })

  it('keeps a container’s tab under its name in its context, whatever its id', () => {
    expect(view.keyOf(api)).toBe(view.keyOf({ ...api, id: 'made again' }))
    expect(view.keyOf(api)).not.toBe(view.keyOf({ ...api, name: 'shop-api-2' }))
    expect(view.keyOf(api)).not.toBe(view.keyOf({ ...api, context: 'remote' }))
    expect(view.keyOf({ ...api, endpoint: 'ssh://'.padEnd(400, 'x') })).toMatch(/^container:[0-9a-f]{14}$/)
  })

  it('finds the same container, or the one made again under its name', () => {
    const items = [{ id: 'def', name: 'shop-api-1' }, { id: 'abc', name: 'renamed' }]
    expect(view.containerOf(items, api)).toEqual({ id: 'abc', name: 'renamed' })
    expect(view.containerOf([items[0]], api)).toEqual({ id: 'def', name: 'shop-api-1' })
    expect(view.containerOf([], api)).toBeNull()
  })
})
