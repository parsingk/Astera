// Which roots are watched, and that a root whose servers are started again stays watched meanwhile (final review: the
// servers' going and coming closed the watch that had just been made anew and opened another, which hears only once it is up)
import { describe, expect, it } from 'vitest'
import type { LspServerStatus } from '../../core/lsp/model'
import { createRootFollower } from './rootFollower'

const server = (root: string, status: LspServerStatus['status'] = 'running'): LspServerStatus => ({ server: 'typescript', root, status }) as LspServerStatus
function rig(roots: string[]) {
  const r = {
    theirs: roots,
    status: roots.map((x) => server(x)),
    followed: [] as string[][],
    restart: async (_root: string): Promise<void> => {}
  }
  const f = createRootFollower({
    watch: { follow: (x) => void r.followed.push([...x]), again: async () => roots },
    theirs: () => r.theirs,
    status: () => r.status,
    restartRoot: (root) => r.restart(root)
  })
  return { r, f }
}

describe('createRootFollower', () => {
  it('watches the roots of running and starting servers that a paired computer has files open in, each once', () => {
    const { r, f } = rig(['/a', '/b', '/c'])
    r.status = [server('/a'), server('/a', 'starting'), server('/b', 'failed'), server('/c'), server('/mine')]
    r.theirs = ['/a', '/b']
    f.follow()
    expect(r.followed).toEqual([['/a']])
  })
  it('a root stays watched from the look anew until its servers are there again', async () => {
    const { r, f } = rig(['/a', '/b'])
    r.restart = async (root) => {
      // The servers go, which the manager says, and come back, which it says too
      r.status = r.status.filter((s) => s.root !== root)
      f.follow()
      await Promise.resolve()
      r.status = [...r.status, server(root, 'starting')]
      f.follow()
    }
    expect(await f.lost()).toEqual(['/a', '/b'])
    expect(r.followed.length).toBeGreaterThan(3)
    for (const x of r.followed) expect([...x].sort()).toEqual(['/a', '/b'])
  })
  it('a root whose servers do not come back is watched no more', async () => {
    const { r, f } = rig(['/a'])
    r.restart = async () => void (r.status = [])
    await f.lost()
    expect(r.followed.at(-1)).toEqual([])
  })
})
