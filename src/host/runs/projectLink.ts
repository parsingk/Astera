// The file of a project that a printed path names (remote render and outputs design §7.8). A run's console and a remote
// session's terminal both print paths: relative to the folder the program ran in, absolute, or the package path a stack
// trace gives. Each candidate is tried in turn, and one counts only when it is inside the project, the project's read
// rules give it to an agent's reader (no credential file), and it is a regular file. The answer is the path from the
// project's root, the one the window opens a remote file by; nothing outside the project is ever named.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { consolePathCandidates } from '../../core/run/consolePath'
import { readablePath } from '../../core/files/remoteFiles'
import { isPathWithin } from '../../core/files/tree'

export async function resolveProjectLink(a: { root: string; cwd: string; target: string }): Promise<{ rel: string } | null> {
  if (a.target === '') return null
  for (const candidate of consolePathCandidates(a.cwd, a.target)) {
    if (!isPathWithin(a.root, candidate)) continue
    const rel = path.relative(a.root, candidate).split(path.sep).join('/')
    if (rel === '') continue
    const real = await readablePath(a.root, rel, { credentials: false })
    if (typeof real !== 'string') continue
    const isFile = await fs.stat(real).then(
      (st) => st.isFile(),
      () => false
    )
    if (isFile) return { rel }
  }
  return null
}
