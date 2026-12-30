// Finding a Job or a session by its name, over the lists of every computer that are on this phone. Nothing is asked of them.
import type { JobRow, ProjectRow, SessionRow } from '../../../../packages/mobile-client/src'
import { jobSections, SECTIONS } from './jobs'

export interface Searched {
  runtimeId: string
  jobs: readonly JobRow[]
  sessions: readonly SessionRow[]
  projects: readonly ProjectRow[]
}
export const STATES = ['waiting', 'running', 'done', 'failed'] as const
export type State = (typeof STATES)[number]
export interface Filter {
  state: State | null
  /** By its name: the same one on two computers is one project. */
  project: string | null
}
export interface Hit<T> {
  computer: string
  row: T
}

const folded = (text: string): string => text.normalize('NFC').toLowerCase()

export const projectsOf = (computers: readonly Searched[]): string[] => [...new Set(computers.flatMap((c) => c.projects.map((p) => p.name)))].sort((a, b) => a.localeCompare(b))

export function found(q: string, filter: Filter, computers: readonly Searched[], now: number): { jobs: Hit<JobRow>[]; sessions: Hit<SessionRow>[] } {
  const words = folded(q).split(/\s+/).filter(Boolean)
  if (words.length === 0 && filter.state === null && filter.project === null) return { jobs: [], sessions: [] }
  const has = (...texts: (string | null | undefined)[]): boolean => {
    const all = folded(texts.filter(Boolean).join('\n'))
    return words.every((w) => all.includes(w))
  }
  const of = <T extends { projectId?: string }>(c: Searched, rows: readonly T[], is: (row: T) => boolean): Hit<T>[] => {
    const inProject = (row: T): boolean => filter.project === null || c.projects.some((p) => p.id === row.projectId && p.name === filter.project)
    return rows.filter((row) => inProject(row) && is(row)).map((row) => ({ computer: c.runtimeId, row }))
  }
  return {
    jobs: computers.flatMap((c) => {
      const s = jobSections(c.jobs, now)
      const by: Record<State, JobRow[]> = { waiting: s.waiting, running: s.running, done: [...s.today, ...s.before].filter((j) => j.outcome === 'completed'), failed: [...s.today, ...s.before].filter((j) => j.outcome === 'failed') }
      return of(c, filter.state === null ? SECTIONS.flatMap((k) => s[k]) : by[filter.state], (j) => has(j.title))
    }),
    sessions: filter.state === null ? computers.flatMap((c) => of(c, c.sessions, (s) => has(s.title, s.last))) : []
  }
}
