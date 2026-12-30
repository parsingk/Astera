// What a paired computer offers a Job of this one (several-remotes design §9): whether it holds the same repository, and with
// which accounts and run configurations. Asked over the Host's own links, once for each time somebody looks.
import type { Computer, ComputersPort } from '../core/orchestration/computers'
import { candidateCommits } from '../core/orchestration/exec/commitBundle'
import { RemoteError } from '../core/remote/client'
import { TASK_MEDIA_CAPABILITY } from '../core/remote/outputs'
import { PLACEMENTS_CAPABILITY } from '../core/remote/placements'
import type { RemoteLinks } from './remoteLinks'

/** Somebody is looking at a list: a computer that has not answered by then is offline to them. */
export const COMPUTER_ANSWER_MS = 15_000

interface Offered {
  accounts: Computer['accounts']
  projects: { projectId: string; name: string; path: string; commits: string[]; checks: Computer['checks'] }[]
}

export function createRemoteComputers(d: {
  links: Pick<RemoteLinks, 'call' | 'paired'>
  /** Whether an app places the Tasks now instead of this Host. */
  keptByApp(): boolean
  log(m: string): void
  answerMs?: number
}): ComputersPort {
  const { links } = d
  /** One question of somebody who looks; null when it is not answered in time. */
  const ask = async (runtimeId: string, cmd: string, args: Record<string, unknown>) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), d.answerMs ?? COMPUTER_ANSWER_MS)))
    try {
      return await Promise.race([links.call(runtimeId, cmd, args), late])
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    keptByApp: () => d.keptByApp(),
    paired: async () => (await links.paired()).map(({ runtimeId, name }) => ({ runtimeId, name })),
    async media(work, cmd, args) {
      const r = await ask(work.runtimeId, cmd, { ...args, key: work.key })
      if (r !== null && !(r instanceof RemoteError) && r.status === 200) return r
      const its = (await links.paired().catch(() => [])).find((p) => p.runtimeId === work.runtimeId)
      const on = its?.name ?? work.computer
      if (r === null || r instanceof RemoteError) return { status: 503, body: { error: `${on} does not answer now`, code: 'RUNTIME_OFFLINE', on } }
      if (!its?.capabilities?.includes(TASK_MEDIA_CAPABILITY)) return { status: 501, body: { error: `${on} needs a newer Astera`, code: 'NOT_OFFERED', on } }
      return r
    },
    async read(root, runtimeId, projectId) {
      const find = async () => (await links.paired()).find((p) => p.runtimeId === runtimeId)
      const before = await find()
      if (!before) return null
      const row = (p: typeof before, state: Computer['state'], more: Partial<Computer> = {}): Computer => ({
        runtimeId,
        name: p.name,
        ...(p.os !== undefined ? { os: p.os } : {}),
        state,
        ...(p.version !== undefined ? { version: p.version } : {}),
        accounts: [],
        checks: [],
        ...more
      })
      if (before.disconnected) return row(before, 'offline', { code: 'RUNTIME_DISCONNECTED' })
      const commits = await candidateCommits(root, 'HEAD')
      const r = await ask(runtimeId, 'placements-match', { commits, choices: true })
      if (r === null) return row(before, 'offline')
      if (r instanceof RemoteError) return row(before, 'offline', { code: r.code })
      // The hello that came with the answer says more than the pairing kept
      const now = (await find()) ?? before
      if (now.permission !== 'full-control') return row(now, 'read-only')
      if (!now.capabilities?.includes(PLACEMENTS_CAPABILITY)) return row(now, 'old')
      if (r.status !== 200) {
        d.log(`computers: ${now.name} did not say what it has: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`)
        return row(now, r.status === 501 ? 'old' : 'offline')
      }
      const { accounts, projects } = r.body as Offered
      // The clone that is nearest to this one's work, or the first registered of two that are as near
      const near = (p: Offered['projects'][number]): number => commits.indexOf(p.commits[0])
      // Registered anew it has another id, and is the same repository since it has the commits
      const project = projects.find((p) => p.projectId === projectId) ?? [...projects].sort((a, b) => near(a) - near(b))[0]
      return project ? row(now, 'ready', { project: { id: project.projectId, name: project.name, path: project.path }, accounts, checks: project.checks }) : row(now, 'no-repo')
    }
  }
}
