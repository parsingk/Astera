// R3 gap 1 (2026-12-22 design): the remote Jobs poll notifies once for each wait that starts, never for the first reply
import { describe, it, expect } from 'vitest'
import { nextBaseline, newWaits } from './needsPersonWatch'
import type { JobRow, JobTask, NeedsPersonKind, OrchSnapshot } from '../../../core/types'

const task = (id: string, wait: NeedsPersonKind | null, sessionId = `s_${id}`): JobTask =>
  ({ id, title: `task ${id}`, status: 'dispatched', openGates: 0, sessionId, ...(wait ? { needsPerson: { kind: wait } } : {}) }) as JobTask
const snap = (tasks: JobTask[], o: { offline?: boolean; children?: JobTask[] } = {}): OrchSnapshot =>
  ({
    runs: [
      {
        id: 'job_1',
        objective: 'o',
        tasks,
        ...(o.children ? { children: [{ id: 'run_c', objective: 'o', tasks: o.children } as unknown as JobRow] } : {})
      } as unknown as JobRow
    ],
    projectFolderBusy: false,
    ...(o.offline !== undefined ? { runtime: { offline: o.offline } } : {})
  }) as OrchSnapshot

describe('newWaits', () => {
  it('treats the first reply as a baseline', () => {
    expect(newWaits(null, snap([task('a', 'question')]))).toEqual([])
  })
  it('announces a Task that starts waiting', () => {
    expect(newWaits(snap([task('a', null)]), snap([task('a', 'question')]))).toEqual([{ sessionId: 's_a', title: 'task a' }])
  })
  it('announces each new wait in the same session', () => {
    const one = snap([task('a', 'question')])
    const answered = snap([task('a', null)])
    expect(newWaits(one, answered)).toEqual([])
    expect(newWaits(answered, snap([task('a', 'permission')]))).toEqual([{ sessionId: 's_a', title: 'task a' }])
  })
  it('does not announce a wait that only changed kind', () => {
    expect(newWaits(snap([task('a', 'question')]), snap([task('a', 'permission')]))).toEqual([])
  })
  it('does not announce again across an offline reply', () => {
    const waiting = snap([task('a', 'question')])
    const offline = snap([task('a', 'question')], { offline: true })
    expect(newWaits(waiting, offline)).toEqual([])
    const kept = nextBaseline(waiting, offline)
    expect(kept).toBe(waiting)
    expect(newWaits(kept, snap([task('a', 'question')], { offline: false }))).toEqual([])
  })
  it('reads scheduled children too', () => {
    expect(newWaits(snap([], { children: [task('c', null)] }), snap([], { children: [task('c', 'input')] }))).toEqual([{ sessionId: 's_c', title: 'task c' }])
  })
  it('needs a session to open', () => {
    expect(newWaits(snap([task('a', null)]), snap([{ ...task('a', 'input'), sessionId: undefined }]))).toEqual([])
  })
})
