import type { LspServerStatus } from '../../core/lsp/model'
import type { LspRootWatch } from './rootWatch'

/**
 * Which roots this Host watches for its language servers: those of the running and starting servers that a paired
 * computer has files open in, as the app's own explorer tells this machine's saves. And what is done when more files
 * changed than the system could tell of (remote verification design F3): the roots are watched anew, and then their
 * servers are started again, which read the disk. A root stays watched while its servers go and come back: a watch let
 * go of and made again hears nothing until every folder of it has one.
 */
export function createRootFollower(d: {
  watch: Pick<LspRootWatch, 'follow' | 'again'>
  /** The roots paired computers have files open in. */
  theirs(): readonly string[]
  status(): LspServerStatus[]
  /** Resolves once the root's servers were started again, or none of them had anything open any more. */
  restartRoot(root: string): Promise<void>
}): {
  /** The servers' states or the open files moved. */
  follow(): void
  /** The roots whose servers were started again. */
  lost(): Promise<string[]>
} {
  const restarting = new Set<string>()
  const follow = (): void => {
    const theirs = new Set(d.theirs())
    const live = d.status().filter((s) => (s.status === 'running' || s.status === 'starting') && theirs.has(s.root))
    d.watch.follow([...new Set([...live.map((s) => s.root), ...restarting])])
  }
  return {
    follow,
    async lost() {
      const roots = await d.watch.again()
      for (const root of roots) restarting.add(root)
      try {
        await Promise.all(roots.map((root) => d.restartRoot(root)))
      } finally {
        for (const root of roots) restarting.delete(root)
        follow()
      }
      return roots
    }
  }
}
