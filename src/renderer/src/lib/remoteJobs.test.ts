import { describe, it, expect } from 'vitest'
import { LOCAL, controlReason, detailOffScreen, detailRunGone, isRemoteRuntime, offlineNote, projectOptions, remoteDetailKey, remoteHold, remoteNewJobFolder, remotePollReady, runtimeOptions } from './remoteJobs'
import type { OrchSnapshot } from '../../../core/types'

const t = (key: string, params?: Record<string, unknown>): string => `${key}${params ? ` ${JSON.stringify(params)}` : ''}`

describe('the remote Jobs view (remote runtime design Phase 6)', () => {
  it('offers this computer first, then each paired Runtime by name', () => {
    expect(runtimeOptions([{ runtimeId: 'rt_a', name: 'Office' }, { runtimeId: 'rt_b', name: 'Build' }], t)).toEqual([
      { value: LOCAL, label: 'jobs.runtime.local' },
      { value: 'rt_a', label: 'Office' },
      { value: 'rt_b', label: 'Build' }
    ])
  })
  it("lists the Runtime's projects by name, then unregistered folders last", () => {
    expect(projectOptions([{ id: 'p1', name: 'repo', path: '/srv/repo' }, { id: 'unregistered', name: null, path: null }], t)).toEqual([
      { value: 'p1', label: 'repo' },
      { value: 'unregistered', label: 'jobs.runtime.unregistered' }
    ])
  })
  it('only a paired Runtime is remote', () => {
    expect(isRemoteRuntime(LOCAL)).toBe(false)
    expect(isRemoteRuntime('rt_a')).toBe(true)
  })
  it('offline says it may still be running, with when it was last seen, and never failed; online says nothing', () => {
    const note = offlineNote({ runtimeId: 'rt_a', offline: true, stale: true, version: 3 }, 'Office', '2026-10-08T01:02:03.000Z', t, (iso) => `at ${iso}`)
    expect(note).toBe('jobs.runtime.offline {"name":"Office"} jobs.runtime.lastSeen {"at":"at 2026-10-08T01:02:03.000Z"}')
    expect(note).not.toMatch(/fail/i)
    expect(offlineNote({ runtimeId: 'rt_a', offline: false, stale: false, version: 3 }, 'Office', null, t, (iso) => iso)).toBeNull()
    expect(offlineNote(undefined, 'Office', null, t, (iso) => iso)).toBeNull()
  })
})

// Phase 6 review minors.
describe('the remote Jobs view, review minors', () => {
  it('marks a paired Runtime that did not answer the last time it was asked', () => {
    expect(runtimeOptions([{ runtimeId: 'rt_a', name: 'Office', offline: true }, { runtimeId: 'rt_b', name: 'Build', offline: false }], t)).toEqual([
      { value: LOCAL, label: 'jobs.runtime.local' },
      { value: 'rt_a', label: 'jobs.runtime.optionOffline {"name":"Office"}' },
      { value: 'rt_b', label: 'Build' }
    ])
  })
  it("polls a Runtime only with that Runtime's own project, never the last Runtime's", () => {
    // R3 gap 1: the Jobs view or sidebar being closed no longer stops it; the Jobs panel's choice does
    const base = { runtimeId: 'rt_b', project: 'p1', projectFor: 'rt_b' }
    expect(remotePollReady(base)).toBe(true)
    expect(remotePollReady({ ...base, projectFor: 'rt_a' })).toBe(false)
    expect(remotePollReady({ ...base, project: null })).toBe(false)
    expect(remotePollReady({ ...base, runtimeId: LOCAL, projectFor: LOCAL })).toBe(false)
  })
  // Remote status design §7.8: nothing is asked of a Runtime this computer disconnected from
  it('polls nothing of a disconnected Runtime, and says so in the place of "does not answer"', () => {
    const base = { runtimeId: 'rt_b', project: 'p1', projectFor: 'rt_b' }
    expect(remotePollReady({ ...base, disconnected: true })).toBe(false)
    expect(remotePollReady({ ...base, disconnected: false })).toBe(true)
    const t = ((key: string, p?: Record<string, string | number>) => `${key}${p ? JSON.stringify(p) : ''}`) as never
    expect(offlineNote(undefined, 'Build', null, t, (iso) => iso, true)).toBe('settings.remote.now.disconnected.band{"name":"Build"}')
    // What it last showed is still shown, under that line, never "does not answer"
    const view = { runtimeId: 'rt_b', offline: true, stale: true, version: 1 }
    expect(offlineNote(view, 'Build', '2026-12-25T00:00:00.000Z', t, (iso) => iso, true)).toBe('settings.remote.now.disconnected.band{"name":"Build"}')
    expect(offlineNote(view, 'Build', null, t, (iso) => iso, false)).toBe('jobs.runtime.offline{"name":"Build"}')
  })
  it("a remote detail is asked again only when its own row or the Runtime's reach changes", () => {
    const row = (id: string, eventCount: number) => ({ id, objective: id, status: 'running', eventCount }) as unknown as OrchSnapshot['runs'][number]
    const snap = (rows: OrchSnapshot['runs'], offline = false): OrchSnapshot =>
      ({ runs: rows, projectFolderBusy: false, runtime: { runtimeId: 'rt_a', offline, stale: false, version: 1 } }) as OrchSnapshot
    const a = remoteDetailKey(snap([row('run_1', 3), row('run_2', 1)]), 'run_1')
    expect(remoteDetailKey(snap([row('run_1', 3), row('run_2', 9)]), 'run_1')).toBe(a)
    expect(remoteDetailKey(snap([row('run_1', 4), row('run_2', 1)]), 'run_1')).not.toBe(a)
    expect(remoteDetailKey(snap([row('run_1', 3), row('run_2', 1)], true), 'run_1')).not.toBe(a)
    expect(remoteDetailKey(null, 'run_1')).toBe('none')
  })
})

// Phase 7: a new remote Job's folder, and when control is off.
describe('remote Job control (Phase 7)', () => {
  it("a new remote Job is made in the Runtime project's own folder, never under unregistered folders", () => {
    const projects = [{ id: 'p1', name: 'repo', path: '/srv/repo' }, { id: 'unregistered', name: null, path: null }]
    expect(remoteNewJobFolder(projects, 'p1')).toBe('/srv/repo')
    expect(remoteNewJobFolder(projects, 'unregistered')).toBeNull()
    expect(remoteNewJobFolder(projects, 'nope')).toBeNull()
    expect(remoteNewJobFolder(null, 'p1')).toBeNull()
  })
  it('control is off with a reason only for a read-only pairing; an unknown level is read only', () => {
    expect(controlReason('read-only', t)).toBe('jobs.runtime.readOnlyReason')
    expect(controlReason('full-control', t)).toBeNull()
    expect(controlReason('admin', t)).toBe('jobs.runtime.readOnlyReason')
    expect(controlReason(undefined, t)).toBe('jobs.runtime.readOnlyReason')
  })
})

// Phase 7 hand check: a Run made on a Runtime is not in the view's list until the next read, so its detail does not
// close for being missing before it was ever there. Once seen, a Run that goes (deleted there) closes it.
describe('closing a detail whose Run is gone', () => {
  it('a remote detail closes only for a Run it has seen; a local one as before', () => {
    expect(detailRunGone({ remote: true, found: false, seen: false })).toBe(false)
    expect(detailRunGone({ remote: true, found: false, seen: true })).toBe(true)
    expect(detailRunGone({ remote: true, found: true, seen: true })).toBe(false)
    expect(detailRunGone({ remote: false, found: false, seen: false })).toBe(true)
    expect(detailRunGone({ remote: false, found: true, seen: false })).toBe(false)
  })
})

// G8 demo: leaving the Jobs view clears its snapshot, so a detail left open there had no Run to draw — no title, graph
// or GitHub block. It closes instead.
describe('closing a detail when the Jobs view leaves the screen', () => {
  it('closes when Jobs is not the open view or the sidebar is collapsed, and only then', () => {
    expect(detailOffScreen({ jobsOpen: true, sidebarOpen: true })).toBe(false)
    expect(detailOffScreen({ jobsOpen: false, sidebarOpen: true })).toBe(true)
    expect(detailOffScreen({ jobsOpen: true, sidebarOpen: false })).toBe(true)
  })
})

describe('remoteHold: what a paired Runtime says of work it holds back (short resources design §6)', () => {
  const GIB = 1024 ** 3
  const base: OrchSnapshot = { runs: [], projectFolderBusy: false }

  it('reads the hold and how many wait per Run', () => {
    const hold = { why: 'disk', free: 3 * GIB, keep: 5 * GIB }
    expect(remoteHold({ ...base, hold, held: { run_a: 2, run_b: 1 } } as OrchSnapshot)).toEqual({ hold, held: { run_a: 2, run_b: 1 } })
  })

  it('reads the Runs that wait for the computer that handed them over', () => {
    expect(remoteHold({ ...base, away: ['run_a', 3, 'run_b'] } as unknown as OrchSnapshot).away).toEqual(['run_a', 'run_b'])
    expect(remoteHold({ ...base, away: 'run_a' } as unknown as OrchSnapshot).away).toBeUndefined()
    expect(remoteHold({ ...base, away: ['run_a'], runtime: { runtimeId: 'rt_a', version: 3, offline: true } } as unknown as OrchSnapshot).away).toBeUndefined()
  })

  it('an answer with neither says nothing', () => {
    expect(remoteHold(base)).toEqual({ hold: null, held: undefined })
    expect(remoteHold(null)).toEqual({ hold: null, held: undefined })
  })

  it('reads them as another computer\u2019s words: a hold it cannot read is none, a count that is no count is dropped', () => {
    const snapshot = { ...base, hold: { why: 'quota', left: 1 }, held: { run_a: 2, run_b: 0, run_c: -1, run_d: 1.5, run_e: '3', run_f: null } } as unknown as OrchSnapshot
    expect(remoteHold(snapshot)).toEqual({ hold: null, held: { run_a: 2 } })
    expect(remoteHold({ ...base, hold: 'disk', held: [1, 2] } as unknown as OrchSnapshot)).toEqual({ hold: null, held: undefined })
    expect(remoteHold({ ...base, held: 'many' } as unknown as OrchSnapshot)).toEqual({ hold: null, held: undefined })
  })

  it('an answer kept from before the Runtime went out of reach says nothing of now', () => {
    const hold = { why: 'memory', total: 16 * GIB, available: GIB / 2, keepPercent: 5 }
    const kept = { ...base, hold, held: { run_a: 1 }, runtime: { runtimeId: 'rt_a', version: 3, offline: true, stale: true } } as unknown as OrchSnapshot
    expect(remoteHold(kept)).toEqual({ hold: null, held: undefined })
    const live = { ...base, hold, held: { run_a: 1 }, runtime: { runtimeId: 'rt_a', version: 3, offline: false } } as unknown as OrchSnapshot
    expect(remoteHold(live)).toEqual({ hold, held: { run_a: 1 } })
  })
})
