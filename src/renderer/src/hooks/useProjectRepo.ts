// The repository holding the open project (git panel design §3): the status bar's branch item and the Git panel's
// default repository read it. Asked again when the project changes and when the window gets focus, since a `git init`
// or a removed `.git` happens outside the app.
import { useEffect, useState } from 'react'

/** null: no project, or still asking. */
export type ProjectRepo = { root: string } | { notRepo: true } | null

const sameRepo = (a: ProjectRepo, b: ProjectRepo): boolean =>
  a === b || (a !== null && b !== null && ('root' in a ? 'root' in b && a.root === b.root : !('root' in b)))

export function useProjectRepo(projectRoot: string | null): ProjectRepo {
  const [repo, setRepo] = useState<ProjectRepo>(null)
  useEffect(() => {
    setRepo(null)
    if (projectRoot === null) return
    let live = true
    const keep = (next: ProjectRepo): void => {
      if (live) setRepo((cur) => (sameRepo(cur, next) ? cur : next))
    }
    // A rejected ask (the path guard refusing a root) counts as no repository: there is nothing to show for it
    const ask = (): void => void window.api.gitPanel.repoOf(projectRoot).then(keep, () => keep({ notRepo: true }))
    ask()
    window.addEventListener('focus', ask)
    return () => {
      live = false
      window.removeEventListener('focus', ask)
    }
  }, [projectRoot])
  return repo
}
