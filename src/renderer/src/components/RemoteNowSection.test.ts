// Remote status design §7.7 to §7.11: "지금" in a paired Runtime's detail. The view is pure and drawn to a string here;
// what its buttons do is a plain object of functions, called with stand-ins.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { RemoteRuntimeInfo } from '../../../core/types'
import type { OverviewRow, RuntimeOverview } from '../../../core/remote/overview'
import type { NowState } from '../lib/remoteNow'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

import { RemoteNowView, nowActions, type NowActionsDeps, ROW_GONE_LOOK_MS, ROW_GONE_LOOKS } from './RemoteNowSection'

const GIB = 1024 ** 3
const MIB = 1024 ** 2
const AT = Date.parse('2026-12-25T12:00:00.000Z')
/** A key with its params as the mocked provider words them and React escapes them. */
const k = (key: string, p?: Record<string, unknown>): string => (p ? `${key}${JSON.stringify(p)}` : key).replace(/"/g, '&quot;')
const t = (key: string, p?: Record<string, unknown>): string => (p ? `${key}${JSON.stringify(p)}` : key)

const ROWS: OverviewRow[] = [
  { kind: 'job', id: 'run_1', name: 'promo', by: 'you', startedAt: AT - 42 * 60_000, cpu: 180.4, memory: 2.1 * GIB, stop: 'runs-stop' },
  { kind: 'terminal', id: 'sh_1', name: 'mine', by: 'you', startedAt: AT - 3_600_000, cpu: 0, memory: 12 * MIB, stop: 'terminals-close' },
  { kind: 'terminal', id: 'sh_2', name: 'theirs', by: 'other', startedAt: AT - 2 * 3_600_000, cpu: 3, memory: 40 * MIB, stop: null },
  { kind: 'session', id: 's_1', name: 'chat', by: 'runtime', startedAt: null, cpu: null, memory: null, stop: 'sessions-stop' },
  { kind: 'run', id: 'c_1', name: 'dev', by: null, startedAt: AT - 30_000, cpu: 4, memory: 480 * MIB, stop: 'consoles-stop' }
]
const OVERVIEW: RuntimeOverview = {
  at: AT,
  startedAt: new Date(AT - (3 * 24 + 4) * 3_600_000 - 5 * 60_000).toISOString(),
  platform: 'linux',
  cpu: { percent: 42.4, cores: 8 },
  memory: { total: 16 * GIB, available: 4.8 * GIB },
  disk: { free: 56 * GIB, total: 468 * GIB, where: 'projects' },
  jobContinuity: true,
  appAttached: false,
  counts: { jobs: 1, sessions: 1, held: 0, runs: 1, terminals: 2 },
  rowUsage: true,
  rows: ROWS,
  own: { memory: 1.3 * GIB },
  checks: [
    { id: 'disk', status: 'ok' },
    { id: 'agents', status: 'ok' },
    { id: 'media', status: 'warn', code: 'media.noFfprobe' },
    { id: 'service', status: 'fail', code: 'service.notActive', params: { unit: 'astera-runtime' } },
    { id: 'version', status: 'skipped' }
  ]
}
const SSH: RemoteRuntimeInfo = {
  runtimeId: 'rt_a', name: 'build-box', address: '127.0.0.1', port: 47831, permission: 'full-control', lastSeenAt: null, offline: null,
  ssh: { destination: 'build-box' }
} as RemoteRuntimeInfo
const PAIRED: RemoteRuntimeInfo = { runtimeId: 'rt_b', name: 'render-2', address: '10.0.0.2', port: 47831, permission: 'full-control', lastSeenAt: null, offline: null } as RemoteRuntimeInfo
const READ_ONLY: RemoteRuntimeInfo = { ...PAIRED, permission: 'read-only' } as RemoteRuntimeInfo

const ready = (over: Partial<RuntimeOverview> = {}): NowState => ({ phase: 'ready', overview: { ...OVERVIEW, ...over } })
const draw = (p: Partial<Parameters<typeof RemoteNowView>[0]> = {}): string =>
  renderToStaticMarkup(
    React.createElement(RemoteNowView, {
      runtime: SSH,
      state: ready(),
      previews: [],
      busy: null,
      notice: null,
      onRowStop: () => {},
      onClosePreview: () => {},
      onRecheck: () => {},
      onDisconnect: () => {},
      onStopAll: () => {},
      onTurnOff: () => {},
      ...p
    })
  )
/** The table's body rows as strings. */
const bodyRows = (html: string): string[] => html.split('<tbody>')[1]!.split('</tbody>')[0]!.split('</tr>').slice(0, -1)
const cells = (row: string): string[] => [...row.matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/g)].map((m) => m[1]!)
const card = (html: string, n: number): string => html.split('remote-now-card').slice(1)[n]!

describe('RemoteNowView: a Runtime with full control over SSH', () => {
  it('heads the section with how long Astera has been on, in two units by the remote clock', () => {
    const html = draw()
    expect(html).toContain('settings.remote.now.title')
    expect(html).toContain(k('settings.remote.now.uptime', { span: t('settings.remote.now.span.dayHour', { n: 3, m: 4 }) }))
  })

  it('draws three cards: CPU with its cores, memory used of the total, the disk left of the total and where', () => {
    const html = draw()
    expect(html.split('remote-now-card').length - 1).toBe(3)
    expect(card(html, 0)).toContain('settings.remote.now.cpu')
    expect(card(html, 0)).toContain('>42%<')
    expect(card(html, 0)).toContain(k('settings.remote.now.cores', { n: 8 }))
    expect(card(html, 1)).toContain('>11 GB<')
    expect(card(html, 1)).toContain(k('settings.remote.now.memoryCard', { total: '16' }))
    expect(card(html, 2)).toContain(k('settings.remote.now.diskFree', { free: '56' }))
    expect(card(html, 2)).toContain(k('settings.remote.now.diskCard.projects', { total: '468' }))
    // The bars: CPU percent, memory used, disk used
    expect(card(html, 0)).toContain('width:42%')
    expect(card(html, 1)).toContain('width:70%')
    expect(card(html, 2)).toContain('width:88%')
  })

  it('a disk that holds no project says so', () => {
    const html = draw({ state: ready({ disk: { free: 56 * GIB, total: 100 * GIB, where: 'astera' } }) })
    expect(html).toContain(k('settings.remote.now.diskCard.astera', { total: '100' }))
  })

  it('a card carries its level: none at 56 GiB, a warning at 12, a danger at 3', () => {
    const level = (free: number): string => card(draw({ state: ready({ disk: { free, total: 468 * GIB, where: 'projects' } }) }), 2).split('"')[0]!
    expect(level(56 * GIB)).not.toMatch(/is-(warn|danger)/)
    expect(level(12 * GIB)).toContain('is-warn')
    expect(level(3 * GIB)).toContain('is-danger')
    // Memory and CPU by the same table
    expect(card(draw({ state: ready({ memory: { total: 16 * GIB, available: 0.4 * GIB } }) }), 1).split('"')[0]).toContain('is-danger')
    expect(card(draw({ state: ready({ cpu: { percent: 90, cores: 8 } }) }), 0).split('"')[0]).toContain('is-warn')
  })

  it('a machine CPU not measured yet draws no figure, never 0%', () => {
    const html = draw({ state: ready({ cpu: { percent: null, cores: 8 } }) })
    expect(card(html, 0)).not.toContain('0%')
    expect(card(html, 0)).toContain(k('settings.remote.now.cores', { n: 8 }))
  })

  it('a disk that could not be read has no card', () => {
    expect(draw({ state: ready({ disk: null }) }).split('remote-now-card').length - 1).toBe(2)
  })

  it('lists what runs under seven columns, with how many', () => {
    const html = draw()
    const head = html.split('<thead>')[1]!.split('</thead>')[0]!
    expect([...head.matchAll(/<th /g)].length).toBe(7)
    for (const key of ['col.kind', 'col.name', 'col.by', 'col.elapsed', 'cpu', 'memory', 'col.action']) expect(head).toContain(`settings.remote.now.${key}`)
    expect(html).toMatch(/settings\.remote\.now\.running<\/h3><span[^>]*>5<\/span>/)
    expect(bodyRows(html)).toHaveLength(5)
  })

  it('the CPU column says what 100% is when pointed at', () => {
    const head = draw().split('<thead>')[1]!.split('</thead>')[0]!
    expect(head).toMatch(/<th [^>]*title="settings\.remote\.now\.cpuTip"[^>]*>settings\.remote\.now\.cpu</)
  })

  it('a Job row: its kind, name, this PC, how long by the remote clock, its figures, and 멈추기', () => {
    const c = cells(bodyRows(draw())[0]!)
    expect(c[0]).toBe('settings.remote.now.kind.job')
    expect(c[1]).toBe('promo')
    expect(c[2]).toBe('settings.remote.now.by.you')
    expect(c[3]).toBe(k('settings.remote.now.span.min', { n: 42 }))
    expect(c[4]).toBe('180%')
    expect(c[5]).toBe('2.1 GB')
    expect(c[6]).toMatch(/^<button[^>]*>settings\.remote\.now\.row\.stop<\/button>$/)
  })

  it("this caller's terminal has 닫기 and says its memory in MB; another's has no button", () => {
    const rows = bodyRows(draw())
    expect(cells(rows[1]!)[5]).toBe('12 MB')
    expect(cells(rows[1]!)[4]).toBe('0%')
    expect(cells(rows[1]!)[6]).toMatch(/^<button[^>]*>settings\.remote\.now\.row\.close<\/button>$/)
    expect(cells(rows[2]!)[2]).toBe('serverRun.byOther')
    expect(cells(rows[2]!)[6]).toBe('')
  })

  it('a row with nothing measured and no start draws empty cells, never 0%', () => {
    const c = cells(bodyRows(draw())[3]!)
    expect(c[2]).toBe('settings.remote.now.by.runtime')
    expect(c[3]).toBe('')
    expect(c[4]).toBe('')
    expect(c[5]).toBe('')
    expect(c[6]).toMatch(/row\.stop/)
  })

  it('a row nobody is known to have started has an empty cell there, and under a minute is said so', () => {
    const c = cells(bodyRows(draw())[4]!)
    expect(c[2]).toBe('')
    expect(c[3]).toBe('settings.remote.now.span.under')
  })

  it("this app's previews of the Runtime are rows after the rest: this PC, no span, no figures, 닫기", () => {
    const html = draw({ previews: [{ tabId: 'browser:7', title: 'localhost:3000' }] })
    const rows = bodyRows(html)
    expect(rows).toHaveLength(6)
    const c = cells(rows[5]!)
    expect(c[0]).toBe('settings.remote.now.kind.preview')
    expect(c[1]).toBe('localhost:3000')
    expect(c[2]).toBe('settings.remote.now.by.you')
    expect(c.slice(3, 6)).toEqual(['', '', ''])
    expect(c[6]).toMatch(/^<button[^>]*>settings\.remote\.now\.row\.close<\/button>$/)
    expect(html).toMatch(/settings\.remote\.now\.running<\/h3><span[^>]*>6<\/span>/)
  })

  // Final review M10: the head said 45 over a table of five rows and nothing said why. It says how many are shown of
  // how many, as the memory line says used of total
  it('rows the Runtime left out past its limit are counted in the head, after how many the table shows', () => {
    expect(draw({ state: ready({ more: 40 }) })).toMatch(/settings\.remote\.now\.running<\/h3><span[^>]*>5 \/ 45<\/span>/)
    expect(draw({ state: ready({ more: 40 }), previews: [{ tabId: 'browser:7', title: 'localhost:3000' }] })).toMatch(/running<\/h3><span[^>]*>6 \/ 46<\/span>/)
    expect(draw({ state: ready({ more: 0 }) })).toMatch(/settings\.remote\.now\.running<\/h3><span[^>]*>5<\/span>/)
  })

  // Final review M12: a card's level was its colour alone. It carries a shape too, a different one for each level, and
  // the word a reader hears
  it('a card at the warning or the danger level carries a mark that is not colour', () => {
    const low = card(draw({ state: ready({ disk: { free: 12 * GIB, total: 100 * GIB, where: 'projects' } }) }), 2)
    const out = card(draw({ state: ready({ disk: { free: 0.9 * GIB, total: 100 * GIB, where: 'projects' } }) }), 2)
    expect(low).toMatch(/<svg[^>]*class="[^"]*remote-now-mark is-warn/)
    expect(out).toMatch(/<svg[^>]*class="[^"]*remote-now-mark is-danger/)
    expect(low).toContain('<span class="sr-only">settings.remote.now.checks.warn</span>')
    expect(out).toContain('<span class="sr-only">settings.remote.now.checks.warn</span>')
    const fine = card(draw({ state: ready({ disk: { free: 56 * GIB, total: 100 * GIB, where: 'projects' } }) }), 2)
    expect(fine).not.toContain('remote-now-mark')
    expect(fine).not.toContain('<span class="sr-only">settings.remote.now.checks.warn</span>')
  })

  // Real check, finding C: the disk card's last line broke before its last word and left it alone
  it('a card\u2019s last line is balanced and breaks between words', () => {
    const css = readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8')
    expect(css).toMatch(/\.remote-now-foot \{[^}]*text-wrap: balance;[^}]*word-break: keep-all;/)
  })

  // Final review M12: the table is named by the heading over it, and a row's button is off while its stop is on its way
  it('names the table by its heading', () => {
    const html = draw()
    const id = html.match(/<h3 class="remote-now-title" id="([^"]+)">settings\.remote\.now\.running<\/h3>/)?.[1]
    expect(id).toBeTruthy()
    expect(html).toContain(`<table class="remote-now-table" aria-labelledby="${id}">`)
  })
  it('turns a row\u2019s button off while that row is being stopped', () => {
    const html = draw({ stopping: new Set(['job:run_1']) })
    const off = bodyRows(html).filter((r) => /<button[^>]*disabled=""/.test(r))
    expect(off).toHaveLength(1)
    expect(off[0]).toContain('settings.remote.now.row.stop')
    expect(bodyRows(draw()).filter((r) => /<button[^>]*disabled=""/.test(r))).toHaveLength(0)
  })

  it('says what Astera and its language servers hold under the table', () => {
    expect(draw()).toContain(k('settings.remote.now.own', { size: '1.3 GB' }))
    expect(draw({ state: ready({ own: { memory: null } }) })).not.toContain('settings.remote.now.own')
    expect(draw({ state: ready({ own: undefined }) })).not.toContain('settings.remote.now.own')
  })

  it('a Windows Runtime (no row figures): empty CPU and memory cells and no own line', () => {
    const html = draw({ state: ready({ rowUsage: false }) })
    for (const row of bodyRows(html)) expect(cells(row).slice(4, 6)).toEqual(['', ''])
    expect(html).not.toContain('settings.remote.now.own')
  })

  it('nothing running: one line in the table place, and 모두 멈추기 off with its line changed', () => {
    const html = draw({ state: ready({ rows: [], counts: { jobs: 0, sessions: 0, held: 0, runs: 0, terminals: 0 } }) })
    expect(html).not.toContain('<table')
    expect(html).toContain('settings.remote.now.empty')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>settings\.remote\.now\.stopAll\.label<\/button>/)
    expect(html).toContain('settings.remote.now.stopAll.none')
    expect(html).not.toContain('settings.remote.now.stopAll.line')
  })

  it('점검: the counts with a failure, one block per check that is not ok, the passed names in one line', () => {
    const html = draw()
    expect(html).toContain('settings.remote.now.checks.title')
    expect(html).toContain(k('settings.remote.now.checks.countsFail', { ok: 2, warn: 1, fail: 1 }))
    expect(html.split('remote-now-check ').length - 1).toBe(2)
    expect(html).toContain('settings.remote.now.checks.warn')
    expect(html).toContain('settings.remote.now.case.media.noFfprobe.title')
    expect(html).toContain('settings.remote.now.case.media.noFfprobe.line')
    expect(html).toContain('settings.remote.now.checks.fail')
    expect(html).toContain(k('settings.remote.now.case.service.notActive.title', { unit: 'astera-runtime' }))
    expect(html).toContain(k('settings.remote.now.checks.passed', { names: 'settings.remote.now.check.disk, settings.remote.now.check.agents' }))
    expect(html).toMatch(/<button[^>]*>settings\.remote\.now\.checks\.again<\/button>/)
  })

  it('with no failure the counts are the two', () => {
    const html = draw({ state: ready({ checks: [{ id: 'disk', status: 'ok' }, { id: 'media', status: 'warn', code: 'media.noFfprobe' }] }) })
    expect(html).toContain(k('settings.remote.now.checks.counts', { ok: 1, warn: 1 }))
    expect(html).not.toContain('countsFail')
  })

  it('a check whose case this app has no words for draws its name and status word alone', () => {
    const html = draw({ state: ready({ checks: [{ id: 'agents', status: 'warn', code: 'agents.hidden', params: { tools: 'git' } }] }) })
    const block = html.split('remote-now-check ')[1]!.split('</div>')[0]!
    expect(block).toContain('settings.remote.now.checks.warn')
    expect(block).toContain('settings.remote.now.check.agents')
    expect(html).not.toContain('settings.remote.now.case.')
  })

  it('while the checks are read again the button waits', () => {
    expect(draw({ busy: 'checks' })).toMatch(/<button[^>]*disabled=""[^>]*>settings\.remote\.now\.checks\.again<\/button>/)
  })

  it('offers the three actions, each with its line', () => {
    const html = draw()
    expect(html.split('remote-now-action"').length - 1).toBe(3)
    expect(html).toMatch(/<button[^>]*>settings\.remote\.now\.disconnect\.label<\/button>/)
    expect(html).toContain('settings.remote.now.disconnect.line')
    expect(html).toMatch(/<button[^>]*>settings\.remote\.now\.stopAll\.label<\/button>/)
    expect(html).toContain(k('settings.remote.now.stopAll.line', { n: 5 }))
    expect(html).toMatch(/<button[^>]*>settings\.remote\.now\.turnOff\.label<\/button>/)
    expect(html).toContain('settings.remote.now.turnOff.line')
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>settings\.remote\.now\.(stopAll|turnOff|disconnect)\.label/)
  })

  it('a chat the remote app holds is not among what 모두 멈추기 ends', () => {
    const html = draw({ state: ready({ counts: { jobs: 1, sessions: 3, held: 2, runs: 1, terminals: 2 } }) })
    expect(html).toContain(k('settings.remote.now.stopAll.line', { n: 5 }))
  })

  it("while the remote's own app is open Astera 끄기 is off and says why", () => {
    const html = draw({ state: ready({ appAttached: true }) })
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>settings\.remote\.now\.turnOff\.label<\/button>/)
    expect(html).toContain('settings.remote.now.turnOff.appOpen')
    expect(html).not.toContain('settings.remote.now.turnOff.line')
  })

  it('while it is being turned off the button says so and every action waits', () => {
    const html = draw({ busy: 'turnOff' })
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>settings\.remote\.now\.turnOff\.busy<\/button>/)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>settings\.remote\.now\.stopAll\.label<\/button>/)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>settings\.remote\.now\.disconnect\.label<\/button>/)
    expect(bodyRows(html)[0]).toMatch(/<button[^>]*disabled=""[^>]*>settings\.remote\.now\.row\.stop/)
  })

  it('says what the last wide action did in a live line', () => {
    expect(draw({ notice: 'done-line' })).toMatch(/role="status"[^>]*>done-line</)
    expect(draw()).toMatch(/role="status"[^>]*><\/p>/)
  })
})

describe('RemoteNowView: the other faces (§7.11)', () => {
  it('a pairing with no SSH route has no Astera 끄기', () => {
    const html = draw({ runtime: PAIRED })
    expect(html.split('remote-now-action"').length - 1).toBe(2)
    expect(html).not.toContain('settings.remote.now.turnOff')
    expect(html).toContain('settings.remote.now.stopAll.label')
  })

  it('read-only: no action column, and 연결 끊기 alone with the read-only line', () => {
    const rows = ROWS.map((r) => ({ ...r, stop: null }))
    const html = draw({ runtime: READ_ONLY, state: ready({ rows, counts: { jobs: 1, sessions: 1, held: 0, runs: 1, terminals: null } }), previews: [{ tabId: 'browser:7', title: 'p' }] })
    const head = html.split('<thead>')[1]!.split('</thead>')[0]!
    expect([...head.matchAll(/<th /g)].length).toBe(6)
    expect(head).not.toContain('col.action')
    for (const row of bodyRows(html)) expect(cells(row)).toHaveLength(6)
    expect(html).not.toContain('settings.remote.now.row.')
    expect(html.split('remote-now-action"').length - 1).toBe(1)
    expect(html).toMatch(/<button[^>]*>settings\.remote\.now\.disconnect\.label<\/button>/)
    expect(html).toContain('serverRun.readOnly')
    expect(html).not.toContain('settings.remote.now.disconnect.line')
    expect(html).not.toContain('stopAll')
    expect(html).not.toContain('turnOff')
  })

  it('an older remote: one line with its name, 연결 끊기, and neither wide action', () => {
    const html = draw({ state: { phase: 'older' } })
    expect(html).toContain(k('settings.remote.now.older', { name: 'build-box' }))
    expect(html).not.toContain('remote-now-card')
    expect(html).not.toContain('<table')
    expect(html).toMatch(/<button[^>]*>settings\.remote\.now\.disconnect\.label<\/button>/)
    expect(html).not.toContain('stopAll')
    expect(html).not.toContain('turnOff')
  })

  it('while the first answer is on its way: one line and nothing to press', () => {
    const html = draw({ state: { phase: 'reading' } })
    expect(html).toContain('settings.remote.now.reading')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('remote-now-card')
  })

  it('a read that failed shows the failure line in the section place, and 연결 끊기 stays', () => {
    const html = draw({ state: { phase: 'failed', code: 'REMOTE_TIMEOUT', message: 'slow' } })
    expect(html).toContain(k('settings.remote.failed', { code: 'REMOTE_TIMEOUT', message: 'slow' }))
    expect(html).not.toContain('remote-now-card')
    expect(html).toMatch(/<button[^>]*>settings\.remote\.now\.disconnect\.label<\/button>/)
    expect(html).not.toContain('stopAll')
  })
})

describe('nowActions: what the buttons do', () => {
  const setup = (over: Partial<NowActionsDeps> = {}) => {
    const log: string[] = []
    const deps: NowActionsDeps = {
      runtime: { runtimeId: 'rt_a', name: 'build-box' },
      t: t as never,
      call: vi.fn(async (cmd: string) => {
        log.push(`call ${cmd}`)
        return { status: 200, body: {} }
      }),
      confirm: vi.fn(async () => {
        log.push('confirm')
        return true
      }),
      shutdown: vi.fn(async () => {
        log.push('shutdown')
        return { ok: true as const, ping: { ok: false as const, code: 'RUNTIME_OFFLINE', message: 'off', reason: 'gateway-closed' } }
      }),
      disconnect: vi.fn(async () => {
        log.push('disconnect')
        return true
      }),
      again: vi.fn(async (checks: boolean) => void log.push(`again ${checks}`)),
      fail: vi.fn((line: string) => void log.push(`fail ${line}`)),
      setBusy: vi.fn((b: string | null) => void log.push(`busy ${b}`)),
      setNotice: vi.fn((n: string | null) => void log.push(`notice ${n}`)),
      notePing: vi.fn(() => void log.push('notePing')),
      onChanged: vi.fn(() => void log.push('changed')),
      busy: () => null,
      inFlight: new Set<string>(),
      listed: () => false,
      sleep: vi.fn(async (ms: number) => void log.push(`sleep ${ms}`)),
      ...over
    }
    return { deps, log, actions: nowActions(deps) }
  }

  it("a row's button sends that row's stop command with its id, asking nothing, then reads again", async () => {
    const { deps, log, actions } = setup()
    await actions.rowStop(ROWS[0]!)
    expect(deps.call).toHaveBeenCalledWith('runs-stop', { id: 'run_1' })
    expect(deps.confirm).not.toHaveBeenCalled()
    expect(log).toEqual(['call runs-stop', 'again false'])
  })

  it('a row with no stop command sends nothing', async () => {
    const { deps, actions } = setup()
    await actions.rowStop(ROWS[2]!)
    expect(deps.call).not.toHaveBeenCalled()
  })

  it('a second press on a row whose stop is on its way sends nothing more', async () => {
    let answer = (_: { status: number; body: unknown }): void => {}
    const { deps, actions } = setup({ call: vi.fn(() => new Promise<{ status: number; body: unknown }>((r) => (answer = r))) })
    const first = actions.rowStop(ROWS[0]!)
    await actions.rowStop(ROWS[0]!)
    expect(deps.call).toHaveBeenCalledTimes(1)
    answer({ status: 200, body: {} })
    await first
    // And once it has answered the row can be pressed again
    void actions.rowStop(ROWS[0]!)
    expect(deps.call).toHaveBeenCalledTimes(2)
  })

  // Real check, finding A: the Runtime answers that it ended the row while the row's processes are still leaving, so
  // the read right after may list it still. The row then stood for up to five seconds with its button live again
  it('a row still listed after its stop answered is read again each second, with its button off meanwhile', async () => {
    const still = [true, true, false]
    const inFlight = new Set<string>()
    const held: boolean[] = []
    const { log, actions } = setup({ inFlight, listed: (key) => (held.push(inFlight.has(key)), still.shift() ?? false) })
    await actions.rowStop(ROWS[0]!)
    expect(log).toEqual(['call runs-stop', 'again false', `sleep ${ROW_GONE_LOOK_MS}`, 'again false', `sleep ${ROW_GONE_LOOK_MS}`, 'again false'])
    expect(held).toEqual([true, true, true])
    expect(inFlight.size).toBe(0)
    expect(ROW_GONE_LOOK_MS).toBe(1_000)
  })

  it('it looks three times and then leaves the row to the next turn', async () => {
    const inFlight = new Set<string>()
    const { log, actions } = setup({ inFlight, listed: () => true })
    await actions.rowStop(ROWS[0]!)
    expect(log.filter((l) => l.startsWith('sleep'))).toHaveLength(ROW_GONE_LOOKS)
    expect(ROW_GONE_LOOKS).toBe(3)
    expect(inFlight.size).toBe(0)
  })

  it('a row whose stop was refused is not looked for again', async () => {
    const { log, actions } = setup({ call: vi.fn(async () => ({ status: 409, body: { code: 'BUSY', error: 'still starting' } })), listed: () => true })
    await actions.rowStop(ROWS[0]!)
    expect(log.filter((l) => l.startsWith('sleep'))).toEqual([])
  })

  it('a stop the Runtime refuses is said, and the list is read again all the same', async () => {
    const { log, actions } = setup({ call: vi.fn(async () => ({ status: 409, body: { code: 'BUSY', error: 'still starting' } })) })
    await actions.rowStop(ROWS[0]!)
    expect(log).toEqual([`fail ${t('settings.remote.failed', { code: 'BUSY', message: 'still starting' })}`, 'again false'])
  })

  it('a row that ended by itself meanwhile (404) is not an error', async () => {
    const { deps, log, actions } = setup({ call: vi.fn(async () => ({ status: 404, body: { error: 'no such run' } })) })
    await actions.rowStop(ROWS[0]!)
    expect(deps.fail).not.toHaveBeenCalled()
    expect(log).toEqual(['again false'])
  })

  it('a stop that could not be sent is said too', async () => {
    const { log, actions } = setup({ call: vi.fn(async () => Promise.reject(new Error('main is gone'))) })
    await actions.rowStop(ROWS[0]!)
    expect(log[0]).toBe(`fail ${t('settings.remote.failed', { code: 'FAILED', message: 'main is gone' })}`)
    expect(log[1]).toBe('again false')
  })

  it('모두 멈추기 asks first with the counts by kind and how many another computer started', async () => {
    const { deps, actions } = setup()
    await actions.stopAll(OVERVIEW)
    expect(deps.confirm).toHaveBeenCalledWith({
      title: t('settings.remote.now.stopAll.title', { name: 'build-box' }),
      body:
        t('settings.remote.now.stopAll.ends', {
          list: 'settings.remote.now.kind.job 1, settings.remote.now.kind.session 1, settings.remote.now.kind.run 1, settings.remote.now.kind.terminal 2'
        }) +
        '\n' +
        t('settings.remote.now.stopAll.others', { n: 2 }),
      confirmLabel: 'settings.remote.now.stopAll.label',
      cancelFocus: true
    })
  })

  it('with nothing of another computer the question has the one line', async () => {
    const { deps, actions } = setup()
    await actions.stopAll({ ...OVERVIEW, rows: [ROWS[0]!], counts: { jobs: 1, sessions: 0, held: 0, runs: 0, terminals: 0 } })
    expect((deps.confirm as ReturnType<typeof vi.fn>).mock.calls[0]![0].body).toBe(t('settings.remote.now.stopAll.ends', { list: 'settings.remote.now.kind.job 1' }))
  })

  it('answered no, it sends nothing', async () => {
    const { deps, log, actions } = setup({ confirm: vi.fn(async () => false) })
    await actions.stopAll(OVERVIEW)
    expect(deps.call).not.toHaveBeenCalled()
    expect(log).toEqual([])
  })

  it('answered yes, it sends the one command, says how many ended and reads again', async () => {
    const tally = (job: number, session: number, run: number, terminal: number) => ({ job, session, run, terminal })
    const { deps, log, actions } = setup({ call: vi.fn(async () => ({ status: 200, body: { ended: tally(1, 1, 1, 2), left: tally(0, 0, 0, 0) } })) })
    await actions.stopAll(OVERVIEW)
    expect(deps.call).toHaveBeenCalledWith('runtime-stop-all', {})
    expect(log).toEqual(['confirm', 'busy stopAll', 'notice null', `notice ${t('settings.remote.now.stopAll.done', { n: 5 })}`, 'again false', 'busy null'])
  })

  it('says how many could not be stopped when some could not', async () => {
    const { log, actions } = setup({
      call: vi.fn(async () => ({ status: 200, body: { ended: { job: 0, session: 1, run: 1, terminal: 2 }, left: { job: 1, session: 0, run: 0, terminal: 0 } } }))
    })
    await actions.stopAll(OVERVIEW)
    expect(log).toContain(`notice ${t('settings.remote.now.stopAll.doneSome', { n: 4, m: 1 })}`)
  })

  it('a refused stop-all is said, with no word of anything ended, and the list is read again', async () => {
    const { deps, log, actions } = setup({ call: vi.fn(async () => ({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED', error: 'read-only' } })) })
    await actions.stopAll(OVERVIEW)
    expect(deps.fail).toHaveBeenCalledWith(t('settings.remote.failed', { code: 'RUNTIME_PERMISSION_DENIED', message: 'read-only' }))
    expect(log.filter((l) => l.startsWith('notice settings'))).toEqual([])
    expect(log.slice(-2)).toEqual(['again false', 'busy null'])
  })

  it('an answer with no tallies this app can read says nothing ended rather than guessing', async () => {
    const { deps, log, actions } = setup({ call: vi.fn(async () => ({ status: 200, body: { ended: 'all' } })) })
    await actions.stopAll(OVERVIEW)
    expect(deps.fail).not.toHaveBeenCalled()
    expect(log).toContain(`notice ${t('settings.remote.now.stopAll.done', { n: 0 })}`)
  })

  it('while one wide action runs a second press does nothing', async () => {
    const { deps, actions } = setup({ busy: () => 'stopAll' })
    await actions.stopAll(OVERVIEW)
    await actions.turnOff(OVERVIEW)
    expect(deps.confirm).not.toHaveBeenCalled()
  })

  it('Astera 끄기 asks first: how many things end, and that Jobs go on when it is turned on again', async () => {
    const { deps, actions } = setup()
    await actions.turnOff(OVERVIEW)
    expect(deps.confirm).toHaveBeenCalledWith({
      title: t('settings.remote.now.turnOff.title', { name: 'build-box' }),
      body: t('settings.remote.now.turnOff.count', { n: 5 }) + '\n' + 'settings.remote.now.turnOff.jobs',
      confirmLabel: 'settings.remote.now.turnOff.confirm',
      cancelFocus: true
    })
  })

  it('with Job Continuity off there it says Jobs do not go on; with no Job it says nothing of them; with nothing running it has no count', async () => {
    const body = async (o: RuntimeOverview): Promise<string> => {
      const { deps, actions } = setup()
      await actions.turnOff(o)
      return (deps.confirm as ReturnType<typeof vi.fn>).mock.calls[0]![0].body
    }
    expect(await body({ ...OVERVIEW, jobContinuity: false })).toBe(t('settings.remote.now.turnOff.count', { n: 5 }) + '\n' + 'settings.remote.now.turnOff.jobsOff')
    expect(await body({ ...OVERVIEW, counts: { jobs: 0, sessions: 1, held: 0, runs: 0, terminals: 0 } })).toBe(t('settings.remote.now.turnOff.count', { n: 1 }))
    expect(await body({ ...OVERVIEW, counts: { jobs: 0, sessions: 2, held: 2, runs: 0, terminals: 0 } })).toBe('')
  })

  it('answered yes, it turns the remote Astera off over SSH, tells the link what was found, and the list is read again', async () => {
    const { log, actions } = setup()
    await actions.turnOff(OVERVIEW)
    expect(log).toEqual(['confirm', 'busy turnOff', 'notice null', 'shutdown', 'notePing', 'changed', 'busy null'])
  })

  it('answered no, nothing is turned off', async () => {
    const { deps, actions } = setup({ confirm: vi.fn(async () => false) })
    await actions.turnOff(OVERVIEW)
    expect(deps.shutdown).not.toHaveBeenCalled()
  })

  it('a refusal to turn off is said and the status is read again', async () => {
    const { deps, log, actions } = setup({ shutdown: vi.fn(async () => ({ ok: false as const, code: 'RUNTIME_APP_ATTACHED', message: 'its app is open' })) })
    await actions.turnOff(OVERVIEW)
    expect(deps.fail).toHaveBeenCalledWith(t('settings.remote.failed', { code: 'RUNTIME_APP_ATTACHED', message: 'its app is open' }))
    expect(deps.onChanged).not.toHaveBeenCalled()
    expect(log.slice(-2)).toEqual(['again false', 'busy null'])
  })

  it('a turn-off that could not be asked is said too', async () => {
    const { deps, log, actions } = setup({ shutdown: vi.fn(async () => Promise.reject(new Error('main is gone'))) })
    await actions.turnOff(OVERVIEW)
    expect(deps.fail).toHaveBeenCalledWith(t('settings.remote.failed', { code: 'FAILED', message: 'main is gone' }))
    expect(log.at(-1)).toBe('busy null')
  })

  it('연결 끊기 asks nothing: it disconnects and the list is read again', async () => {
    const { deps, log, actions } = setup()
    await actions.disconnect()
    expect(deps.confirm).not.toHaveBeenCalled()
    expect(log).toEqual(['disconnect', 'changed'])
  })

  it('a disconnect main refuses is said and nothing else changes', async () => {
    const { deps, log, actions } = setup({
      disconnect: vi.fn(async (onRefused: (why: { code: string; message: string }) => void) => {
        onRefused({ code: 'RUNTIME_NOT_FOUND', message: 'no such Runtime' })
        return false
      })
    })
    await actions.disconnect()
    // Final review M4: worded as every other refusal on this screen is, its code first
    const line = t('settings.remote.failed', { code: 'RUNTIME_NOT_FOUND', message: 'no such Runtime' })
    expect(deps.fail).toHaveBeenCalledWith(line)
    expect(log).toEqual([`fail ${line}`])
  })

  it('다시 점검 reads the checks again and the button waits meanwhile', async () => {
    const { log, actions } = setup()
    await actions.recheck()
    expect(log).toEqual(['busy checks', 'again true', 'busy null'])
  })
})
