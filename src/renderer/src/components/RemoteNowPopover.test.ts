// Remote status design §7.6: the small window over the status bar's Runtime name. The view is pure and drawn to a string;
// where the window sits is a plain function.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { RemoteRuntimeInfo } from '../../../core/types'
import type { OverviewRow, RuntimeOverview } from '../../../core/remote/overview'
import type { ServerLink } from '../lib/serverLinks'
import type { NowState } from '../lib/remoteNow'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

import { RemoteNowPopoverView, popoverPlace } from './RemoteNowPopover'

const GIB = 1024 ** 3
const AT = Date.parse('2026-12-25T12:00:00.000Z')
const k = (key: string, p?: Record<string, unknown>): string => (p ? `${key}${JSON.stringify(p)}` : key).replace(/"/g, '&quot;')
const t = (key: string, p?: Record<string, unknown>): string => (p ? `${key}${JSON.stringify(p)}` : key)

const row = (over: Partial<OverviewRow>): OverviewRow => ({ kind: 'run', id: 'c_1', name: 'render', by: 'you', startedAt: AT - 60_000, cpu: 410.2, memory: 3.4 * GIB, stop: 'consoles-stop', ...over })
const OVERVIEW: RuntimeOverview = {
  at: AT,
  startedAt: new Date(AT - (3 * 24 + 4) * 3_600_000).toISOString(),
  platform: 'linux',
  cpu: { percent: 42.4, cores: 8 },
  memory: { total: 16 * GIB, available: 4.8 * GIB },
  disk: { free: 56 * GIB, total: 468 * GIB, where: 'projects' },
  jobContinuity: true,
  appAttached: false,
  counts: { jobs: 2, sessions: 1, held: 0, runs: 2, terminals: 1 },
  rowUsage: true,
  rows: [row({}), row({ kind: 'job', id: 'run_1', name: 'promo', cpu: 180, memory: 2.1 * GIB, stop: 'runs-stop' })]
}
const SSH = { runtimeId: 'rt_a', name: 'build-box', address: '127.0.0.1', port: 47831, permission: 'full-control', lastSeenAt: null, offline: null, ssh: { destination: 'build-box' } } as RemoteRuntimeInfo
const PAIRED = { runtimeId: 'rt_b', name: 'render-2', address: '10.0.0.2', port: 47831, permission: 'read-only', lastSeenAt: null, offline: null } as RemoteRuntimeInfo
const UP: ServerLink = { down: false, lastReadAt: null, hostOff: false, disconnected: false }
const DOWN: ServerLink = { down: true, lastReadAt: 1, hostOff: false, disconnected: false }
const OFF: ServerLink = { down: true, lastReadAt: 1, hostOff: true, disconnected: false }
const CUT: ServerLink = { down: true, lastReadAt: 1, hostOff: false, disconnected: true }

const ready = (over: Partial<RuntimeOverview> = {}): NowState => ({ phase: 'ready', overview: { ...OVERVIEW, ...over } })
const draw = (p: Partial<Parameters<typeof RemoteNowPopoverView>[0]> = {}): string =>
  renderToStaticMarkup(
    React.createElement(RemoteNowPopoverView, { runtime: SSH, link: UP, state: ready(), previews: 0, onDisconnect: () => {}, onReconnect: () => {}, onDetails: () => {}, ...p })
  )
const meters = (html: string): string[] => html.split('remote-now-pop-meter ').slice(1)
const button = (label: string): RegExp => new RegExp(`<button[^>]*>${label.replace(/\./g, '\\.')}</button>`)

describe('RemoteNowPopoverView: a connected Runtime', () => {
  it('is a dialog named for the Runtime', () => {
    const html = draw()
    expect(html).toMatch(/^<div[^>]*role="dialog"/)
    expect(html).toMatch(/aria-label="build-box[^"]*settings\.remote\.now\.title"/)
  })
  // Final review M12: a meter's level is not its colour alone
  it('a meter at the warning or the danger level carries a mark and the word a reader hears', () => {
    const m = meters(draw({ state: ready({ disk: { free: 0.9 * GIB, total: 100 * GIB, where: 'projects' } }) }))
    expect(m[2]).toMatch(/<svg[^>]*class="[^"]*remote-now-mark is-danger/)
    expect(m[2]).toContain('<span class="sr-only">settings.remote.now.checks.warn</span>')
    expect(m[0]).not.toContain('remote-now-mark')
  })
  // Final review M12: the focus lands on the element that is the dialog, so its name is said when it opens
  it('the dialog is what takes the focus, not a box around it', () => {
    expect(draw()).toMatch(/^<div[^>]*role="dialog"[^>]*tabindex="-1"/)
    const src = readFileSync(path.join(__dirname, 'RemoteNowPopover.tsx'), 'utf8')
    expect(src).toContain('dialog.current?.focus()')
    expect(src).not.toMatch(/className="remote-now-pop-place"[^>]*tabIndex/)
  })

  it('heads with a green dot, the name, how it is reached, the permission and how long Astera has been on in one unit', () => {
    const html = draw()
    expect(html).toContain('server-dot is-up')
    expect(html).toContain('>build-box<')
    expect(html).toContain('workspace.server.method.ssh')
    expect(html).toContain('settings.remote.connect.fullControl')
    expect(html).toContain(k('settings.remote.now.uptime', { span: t('settings.remote.now.span.day', { n: 3 }) }))
  })

  it('a pairing by string reads as direct, a read-only one says so', () => {
    const html = draw({ runtime: PAIRED })
    expect(html).toContain('workspace.server.method.direct')
    expect(html).toContain('settings.remote.connect.readOnly')
    expect(html).not.toContain('workspace.server.method.ssh')
  })

  it('draws three meters: CPU with its cores, memory used of the total, the disk left', () => {
    const m = meters(draw())
    expect(m).toHaveLength(3)
    expect(m[0]).toContain('settings.remote.now.cpu')
    expect(m[0]).toContain('42%')
    expect(m[0]).toContain(k('settings.remote.now.cores', { n: 8 }))
    expect(m[0]).toContain('width:42%')
    expect(m[1]).toContain(k('settings.remote.now.memoryOf', { used: '11', total: '16' }))
    expect(m[1]).toContain('width:70%')
    expect(m[2]).toContain(k('settings.remote.now.diskFree', { free: '56' }))
    expect(m[2]).toContain('width:88%')
  })

  it('a meter carries its level', () => {
    const level = (over: Partial<RuntimeOverview>, n: number): string => meters(draw({ state: ready(over) }))[n]!.split('"')[0]!
    expect(level({}, 2)).toBe('is-ok')
    expect(level({ disk: { free: 12 * GIB, total: 468 * GIB, where: 'projects' } }, 2)).toBe('is-warn')
    expect(level({ disk: { free: 3 * GIB, total: 468 * GIB, where: 'projects' } }, 2)).toBe('is-danger')
    expect(level({ memory: { total: 16 * GIB, available: 2 * GIB } }, 1)).toBe('is-warn')
    expect(level({ cpu: { percent: 97, cores: 8 } }, 0)).toBe('is-danger')
  })

  it('a disk that could not be read has no meter, and a CPU not measured yet no figure', () => {
    expect(meters(draw({ state: ready({ disk: null }) }))).toHaveLength(2)
    const cpu = meters(draw({ state: ready({ cpu: { percent: null, cores: 8 } }) }))[0]!
    expect(cpu).not.toContain('0%')
    expect(cpu).toContain(k('settings.remote.now.cores', { n: 8 }))
  })

  it('says what runs with a count per kind, this app previews among them', () => {
    const html = draw({ previews: 1 })
    expect(html).toContain('settings.remote.now.running')
    const kinds = html.split('remote-now-pop-kind"').slice(1).map((s) => s.split('</span>')[0]!.replace(/<[^>]+>/g, '').replace(/^>/, ''))
    expect(kinds).toEqual([
      'settings.remote.now.kind.job 2',
      'settings.remote.now.kind.session 1',
      'settings.remote.now.kind.run 2',
      'settings.remote.now.kind.terminal 1',
      'settings.remote.now.kind.preview 1'
    ])
  })

  it('a kind with none is left out, and one not told to a read-only pairing too', () => {
    const html = draw({ runtime: PAIRED, state: ready({ counts: { jobs: 0, sessions: 1, held: 0, runs: 0, terminals: null } }) })
    expect(html.split('remote-now-pop-kind"').length - 1).toBe(1)
    expect(html).toContain('settings.remote.now.kind.session')
    expect(html).not.toContain('settings.remote.now.kind.terminal')
    expect(html).not.toContain('settings.remote.now.kind.preview')
  })

  it('counts what waits last, in the danger tone with its mark while the disk or the memory holds it', () => {
    const kinds = (html: string): string[] => html.split('class="remote-now-pop-kind').slice(1).filter((x) => !x.startsWith('s'))
    const disk = kinds(draw({ state: ready({ waiting: { n: 3, hold: { why: 'disk', free: 3 * GIB, keep: 5 * GIB } } }) }))
    expect(disk).toHaveLength(5)
    expect(disk[4]).toMatch(/^ is-danger">settings\.remote\.now\.kind\.waiting <b>3<\/b>/)
    expect(disk[4]).toContain('remote-now-mark is-danger')
    expect(disk[4]).toContain('<span class="sr-only">settings.remote.now.checks.warn</span>')
    const memory = kinds(draw({ state: ready({ waiting: { n: 1, hold: { why: 'memory', total: 16 * GIB, available: GIB / 2, keepPercent: 5 } } }) }))
    expect(memory[4]).toMatch(/^ is-danger">/)
  })

  it('what waits for a free place among those that run at once is counted plainly, and nothing waiting is not counted', () => {
    const kinds = (html: string): string[] => html.split('class="remote-now-pop-kind').slice(1).filter((x) => !x.startsWith('s'))
    const limit = kinds(draw({ state: ready({ waiting: { n: 2, hold: { why: 'limit', limit: 6, open: 6 } } }) }))
    expect(limit[4]).toMatch(/^">settings\.remote\.now\.kind\.waiting <b>2<\/b>/)
    expect(limit[4]!.split('</span>')[0]).not.toContain('remote-now-mark')
    expect(kinds(draw({ state: ready({ waiting: { n: 0, hold: null } }) }))).toHaveLength(4)
    expect(draw({ state: ready({ waiting: { n: 0, hold: null } }) })).not.toContain('settings.remote.now.kind.waiting')
  })

  it('a meter\u2019s level follows the limits the remote keeps', () => {
    const limits = { jobWorkers: 6, freeDiskGb: 10, freeMemoryPercent: 5 }
    const at = (over: Partial<RuntimeOverview>): string => meters(draw({ state: ready({ disk: { free: 9 * GIB, total: 468 * GIB, where: 'projects' }, ...over }) }))[2]!
    expect(at({ limits })).toMatch(/^is-danger"/)
    expect(at({})).toMatch(/^is-warn"/)
  })

  it('with nothing running it says so', () => {
    const html = draw({ state: ready({ rows: [], counts: { jobs: 0, sessions: 0, held: 0, runs: 0, terminals: 0 } }) })
    expect(html).toContain('settings.remote.now.empty')
    expect(html).not.toContain('remote-now-pop-kind"')
  })

  it('names the busiest thing when one is at half a core or more', () => {
    expect(draw()).toContain(k('settings.remote.now.busiest', { kind: 'settings.remote.now.kind.run', rowName: 'render', cpu: 410, size: '3.4 GB' }))
    expect(draw({ state: ready({ rows: [row({ cpu: 49.9 })] }) })).not.toContain('settings.remote.now.busiest')
    expect(draw({ state: ready({ rows: [row({ cpu: 50, memory: 310 * 1024 ** 2 })] }) })).toContain(
      k('settings.remote.now.busiest', { kind: 'settings.remote.now.kind.run', rowName: 'render', cpu: 50, size: '310 MB' })
    )
  })

  it('a Windows Runtime, whose rows carry no figures, has no busiest line', () => {
    expect(draw({ state: ready({ rowUsage: false }) })).not.toContain('settings.remote.now.busiest')
    expect(draw({ state: ready({ rows: [row({ memory: null })] }) })).not.toContain('settings.remote.now.busiest')
  })

  it('ends with 연결 끊기, its short line, and 자세히', () => {
    const html = draw()
    expect(html).toMatch(button('settings.remote.now.disconnect.label'))
    expect(html).toContain('settings.remote.now.disconnect.short')
    expect(html).toMatch(button('settings.remote.detail.open'))
    expect(html).not.toContain('settings.remote.now.reconnect')
  })
})

// Remote update design §6
describe('RemoteNowPopoverView: a change of version', () => {
  const update = { installed: '1.6.0', running: '1.5.12', waiting: true, working: [], counts: { job: 1, session: 0, run: 0 }, more: 0, ends: { sessions: 0, terminals: 0, coordinated: 0 } }
  it('says in one line that the remote waits to change, and nothing while it only could', () => {
    expect(draw({ state: { phase: 'ready', overview: { ...OVERVIEW, update } } })).toContain('settings.remote.now.update.waiting')
    expect(draw({ state: { phase: 'ready', overview: { ...OVERVIEW, update: { ...update, waiting: false } } } })).not.toContain('settings.remote.now.update')
  })
})

describe('RemoteNowPopoverView: the other states', () => {
  it('a link that is down shows its existing line with a red dot, 연결 끊기 and 자세히, and no meters', () => {
    const html = draw({ link: DOWN })
    expect(html).toContain('server-dot is-down')
    expect(html).toContain('workspace.server.status.down')
    expect(meters(html)).toHaveLength(0)
    expect(html).not.toContain('settings.remote.now.running')
    expect(html).not.toContain('settings.remote.now.uptime')
    expect(html).toMatch(button('settings.remote.now.disconnect.label'))
    expect(html).toMatch(button('settings.remote.detail.open'))
  })

  it("one whose Astera is off says that, not that it is reconnecting", () => {
    const html = draw({ link: OFF })
    expect(html).toContain('workspace.server.status.hostOff')
    expect(html).not.toContain('workspace.server.status.down')
    expect(meters(html)).toHaveLength(0)
  })

  it('a link that is down shows nothing of the last answer', () => {
    expect(draw({ link: DOWN, state: ready() })).not.toContain('settings.remote.now.kind.')
  })

  it('a disconnected Runtime says so with a grey dot and offers 다시 연결, not 연결 끊기', () => {
    const html = draw({ link: CUT })
    expect(html).toMatch(/class="server-dot"/)
    expect(html).toContain('settings.remote.now.disconnected.state')
    expect(html).toMatch(button('settings.remote.now.reconnect'))
    expect(html).not.toContain('settings.remote.now.disconnect.label')
    expect(html).toMatch(button('settings.remote.detail.open'))
    expect(meters(html)).toHaveLength(0)
  })

  it('an older remote: the one line with its name, 연결 끊기 and 자세히', () => {
    const html = draw({ state: { phase: 'older' } })
    expect(html).toContain(k('settings.remote.now.older', { name: 'build-box' }))
    expect(meters(html)).toHaveLength(0)
    expect(html).toMatch(button('settings.remote.now.disconnect.label'))
    expect(html).toMatch(button('settings.remote.detail.open'))
  })

  it('while the first answer is on its way it says so', () => {
    const html = draw({ state: { phase: 'reading' } })
    expect(html).toContain('settings.remote.now.reading')
    expect(meters(html)).toHaveLength(0)
    expect(html).toMatch(button('settings.remote.now.disconnect.label'))
  })

  it('a read that failed shows the failure line', () => {
    const html = draw({ state: { phase: 'failed', code: 'REMOTE_TIMEOUT', message: 'slow' } })
    expect(html).toContain(k('settings.remote.failed', { code: 'REMOTE_TIMEOUT', message: 'slow' }))
    expect(meters(html)).toHaveLength(0)
  })
})

describe('popoverPlace', () => {
  const size = { width: 380, height: 300 }
  const view = { width: 1280, height: 732 }
  it('sits with its bottom 6 px above the anchor, its left edge on the anchor', () => {
    expect(popoverPlace({ left: 12, top: 700, right: 90 }, size, view)).toEqual({ left: 12, bottom: 38 })
  })
  it('an anchor near the right edge keeps the window inside the view', () => {
    expect(popoverPlace({ left: 1200, top: 700, right: 1270 }, size, view)).toEqual({ left: 892, bottom: 38 })
  })
  it('never starts left of the margin, also in a view narrower than the window', () => {
    expect(popoverPlace({ left: 2, top: 700, right: 60 }, size, view).left).toBe(8)
    expect(popoverPlace({ left: 100, top: 700, right: 160 }, size, { width: 300, height: 732 }).left).toBe(8)
  })
  // Real check, finding F: in the small window the line for an older remote broke inside its last word ("없습니" / "다")
  it('the one line in the meters\u2019 place and the busiest line break between words, and a long token still breaks', () => {
    const css = readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8')
    expect(css).toMatch(/\.remote-now-pop-state \{[^}]*word-break: keep-all;[^}]*overflow-wrap: anywhere;/)
    expect(css).toMatch(/\.remote-now-pop-busy \{[^}]*word-break: keep-all;[^}]*overflow-wrap: anywhere;/)
  })

  it('in a view too short for it above the anchor, it comes down so that its top stays in the view', () => {
    expect(popoverPlace({ left: 12, top: 288, right: 90 }, size, { width: 1280, height: 320 })).toEqual({ left: 12, bottom: 12 })
    expect(popoverPlace({ left: 12, top: 168, right: 90 }, size, { width: 1280, height: 200 }).bottom).toBe(8)
  })
})
