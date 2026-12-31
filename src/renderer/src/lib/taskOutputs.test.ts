// Mobile outputs design §6: the videos and images a Task made, on the PC.
import { describe, it, expect } from 'vitest'
import { openTaskFile, taskOutputsOf } from './taskOutputs'

const t = (key: string, p?: Record<string, string | number>): string => (p ? `${key} ${JSON.stringify(p)}` : key)
const media = { total: 1, cut: false, files: [{ rel: 'out/a.mp4', kind: 'video', size: 5, mtimeMs: 1, dir: 'C:\\wt\\a' }] }

describe('taskOutputsOf', () => {
  it('is the list when the Task’s computer gave one', () => {
    expect(taskOutputsOf({ status: 200, body: media }, t)).toEqual({ media })
  })
  it('names the computer that cannot be reached, or whose Astera is too old', () => {
    expect(taskOutputsOf({ status: 503, body: { code: 'RUNTIME_OFFLINE', on: 'build-box' } }, t)).toEqual({ said: 'jobs.outputs.offline {"computer":"build-box"}' })
    expect(taskOutputsOf({ status: 501, body: { code: 'NOT_OFFERED', on: 'build-box' } }, t)).toEqual({ said: 'jobs.outputs.older {"computer":"build-box"}' })
    // The Runtime whose Run it is says it of itself: its name is the window's
    expect(taskOutputsOf({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } }, t, 'laptop')).toEqual({ said: 'jobs.outputs.older {"computer":"laptop"}' })
    expect(taskOutputsOf({ status: 503, body: { code: 'RUNTIME_OFFLINE' } }, t, 'laptop')).toEqual({ said: 'jobs.outputs.offline {"computer":"laptop"}' })
  })
  it('is not said of a Task that is not there, and any other failure is said', () => {
    expect(taskOutputsOf({ status: 404, body: { error: 'unknown task' } }, t)).toBeNull()
    expect(taskOutputsOf({ status: 409, body: { code: 'HOST_NOT_RUNNING', error: 'x' } }, t)).toEqual({ said: 'jobs.outputs.failed' })
    expect(taskOutputsOf({ status: 200, body: { nothing: 'known' } }, t)).toEqual({ said: 'jobs.outputs.failed' })
  })
})

describe('openTaskFile', () => {
  const at = { runtimeId: 'local', computer: 'rt-1', taskId: 'task_1' }
  const files = (o: { link?: { path: string; dir?: true } | null; admitted?: { path: string } | null }) => {
    const asked: string[][] = []
    return {
      asked,
      resolveLink: async (cwd: string, target: string) => (asked.push(['link', cwd, target]), o.link ?? null),
      admitMedia: async (p: string) => (asked.push(['admit', p]), o.admitted ?? null)
    }
  }
  it('one of this computer opens by its path', async () => {
    const f = files({ link: { path: 'C:\\wt\\a\\out\\a.mp4' } })
    expect(await openTaskFile({ rel: 'out/a.mp4', dir: 'C:\\wt\\a' }, at, f)).toEqual({ path: 'C:\\wt\\a\\out\\a.mp4' })
    expect(f.asked).toEqual([['link', 'C:\\wt\\a', 'out/a.mp4']])
  })
  it('one in a folder on a share is let in as the explorer’s are', async () => {
    const f = files({ admitted: { path: '\\\\nas\\p\\out\\a.mp4' } })
    expect(await openTaskFile({ rel: 'out/a.mp4', dir: '\\\\nas\\p' }, at, f)).toEqual({ path: '\\\\nas\\p\\out\\a.mp4' })
    expect(f.asked.at(-1)).toEqual(['admit', '\\\\nas\\p/out/a.mp4'])
  })
  it('one that is gone opens nothing', async () => {
    expect(await openTaskFile({ rel: 'out/a.mp4', dir: 'C:\\wt\\a' }, at, files({}))).toBeNull()
    expect(await openTaskFile({ rel: 'out/a.mp4', dir: 'C:\\wt\\a' }, at, files({ link: { path: 'C:\\wt\\a\\out', dir: true } }))).toBeNull()
  })
  it('one of another computer opens through its Task', async () => {
    const f = files({})
    expect(await openTaskFile({ rel: 'out/a.mp4' }, at, f)).toEqual({ target: { runtimeId: 'local', computer: 'rt-1', taskId: 'task_1', file: 'out/a.mp4' } })
    expect(f.asked).toEqual([])
  })
})
