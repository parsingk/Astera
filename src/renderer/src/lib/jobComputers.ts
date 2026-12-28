// The computers a Job's Tasks may run on, read for its windows (several-remotes design §17): the names at once, then what each
// offers as it answers, so that one that does not answer holds up nothing. Only for this computer's own Jobs: a paired
// Runtime's Job has its computers chosen there.
import { useEffect, useState } from 'react'
import type { Account } from '../../../core/types'
import { HERE, type Computer } from '../../../core/orchestration/computers'
import type { CommandReply, OrchDoor } from './orchDoor'

/** For a new Job in a project folder, or for a Job there is. */
export type ComputersOf = { cwd: string } | { job: string }

export interface ComputerRow {
  runtimeId: string
  name: string
  /** The Job has it. */
  chosen: boolean
  /** Null while it is asked. */
  offers: Computer | null
}

export interface JobComputers {
  /** Whether the Job's Tasks may run on this computer. */
  here: boolean
  rows: ComputerRow[]
  /** Who there is could not be read, so none of this is known. `body` null: the call itself failed. */
  refused?: CommandReply
}

export { HERE }

/** `chosen`: only the ones the Job has. `show` is called with all of them each time one more is known. */
export async function readComputers(command: OrchDoor['command'], of: ComputersOf, chosen: boolean, show: (c: JobComputers) => void): Promise<void> {
  const named = await command('computers-list', { ...of, names: true }).catch(() => null)
  if (named?.status !== 200) return show({ here: true, rows: [], refused: named ?? { status: 0, body: null } })
  const { here, remotes } = named.body as { here: boolean; remotes: { runtimeId: string; name: string; chosen?: true }[] }
  let rows: ComputerRow[] = remotes.filter((r) => !chosen || r.chosen).map(({ runtimeId, name, chosen: has }) => ({ runtimeId, name, chosen: has === true, offers: null }))
  show({ here, rows })
  await Promise.all(
    rows.map(async ({ runtimeId, name }) => {
      const r = await command('computers-list', { ...of, computer: runtimeId }).catch(() => null)
      const said = r?.status === 200 ? (r.body as { remotes: Computer[] }).remotes[0] : undefined
      // Refused with no code of the way there: this repository has no commit another could share
      const unshared = r !== null && r.status !== 200 && (r.body as { code?: unknown } | null)?.code === undefined
      const offers: Computer = said ?? { runtimeId, name, state: unshared ? 'no-repo' : 'offline', accounts: [], checks: [] }
      rows = rows.map((x) => (x.runtimeId === runtimeId ? { ...x, offers } : x))
      show({ here, rows })
    })
  )
}

/** Null until who there is is known, and for a paired Runtime's Job. `of`: null to read nothing. */
export function useJobComputers(door: OrchDoor, of: ComputersOf | null, chosen = false): JobComputers | null {
  const [computers, setComputers] = useState<JobComputers | null>(null)
  const what = of === null || door.runtimeId !== undefined ? null : JSON.stringify(of)
  useEffect(() => {
    setComputers(null)
    if (what === null) return
    let open = true
    void readComputers(door.command, JSON.parse(what) as ComputersOf, chosen, (c) => {
      if (open) setComputers(c)
    })
    return () => {
      open = false
    }
    // The door is made again at each drawing of the app; it is the same one while its project is
  }, [what, chosen, door.projectKey])
  return computers
}

/** Its accounts as the forms take one. One that is not signed in there is refused, so it is not offered. */
export const accountsOn = (c: Computer): Account[] =>
  c.accounts.filter((a) => a.signedIn).map(({ id, label, provider }) => ({ id, label, provider, configDir: '', color: '#888888', createdAt: '' }))

/** Its run configurations a result can be checked with: a compound has no command and no exit code of its own. */
export const checksOn = (c: Computer): { id: string; name: string }[] => c.checks.filter((x) => x.type !== 'compound').map(({ id, name }) => ({ id, name }))
