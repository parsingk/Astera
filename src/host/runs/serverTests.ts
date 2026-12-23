// A server project's test results, for its paired computers (server runs design §5.9): when a server run of a
// configuration that names a test report ends, the Host reads the report as the app reads one of its own runs
// (core/tests/results.ts, the same stale, stopped and merge rules) and keeps the result in its profile's
// `server-test-results/`, apart from the `test-results/` a server's own app keeps. The report is read through the
// project's read rules: a link that leads out of the project, or to a credential file, is not read.
import path from 'node:path'
import type { RunConfig, RunStatus } from '../../core/run/config'
import { readStoredRunConfigs } from '../../core/run/runConfigsFile'
import { PTY_LOST_SIGHT_EXIT_CODE } from '../../core/sessions/pty'
import { readTestReport, type TestReportFs } from '../../core/tests/read'
import { createTestResults, resultOfRun } from '../../core/tests/results'
import type { TestRunResult } from '../../core/tests/model'
import { openChecked, readablePath } from '../../core/files/remoteFiles'
import { promises as fs } from 'node:fs'

export interface ServerTests {
  /** A server run ended: its result kept, read against the stored configurations now; true when one was kept. */
  recordExit(s: RunStatus, cwd: string): Promise<boolean>
  /** A failures-only rerun's root run, with the result it reran, until that run ends. */
  markRerun(runId: string, base: TestRunResult): void
  list(root: string): Promise<TestRunResult[]>
  /** The results of configurations that no longer name a report (or are gone), let go. */
  forgetGone(root: string, before: RunConfig[], after: RunConfig[]): Promise<void>
  /** The project's result count: moves whenever one is kept or let go. */
  seqOf(root: string): number
}

/** The stored configurations that name a test report, by id with their name now: the results a project lists. */
const reporting = (list: readonly RunConfig[]): Map<string, string> =>
  new Map(list.filter((c) => c.testReport !== undefined).map((c) => [c.id, c.name]))

/**
 * The file calls the report reader makes, each through the project's read rules first: a path the rules refuse is read
 * as a file that cannot be opened (`unreadable`), one that is not there as missing. A report is opened only as the
 * regular file the rules just saw, as `files-read` opens one: a link swapped in since, or a pipe, is not opened.
 */
export function serverReportFs(root: string): TestReportFs {
  const refused = (message: string, code: 'ENOENT' | 'EACCES'): Error => Object.assign(new Error(message), { code })
  const allowed = async (p: string): Promise<string> => {
    const rel = path.relative(root, p).split(path.sep).join('/')
    const real = await readablePath(root, rel, { credentials: false })
    if (typeof real === 'string') return real
    throw refused(real.refused.message, real.refused.code === 'FILE_NOT_FOUND' ? 'ENOENT' : 'EACCES')
  }
  return {
    stat: async (p) => fs.stat(await allowed(p)),
    readFile: async (p) => {
      const opened = await openChecked(await allowed(p))
      if (opened === null) throw refused(`${path.basename(p)} is not a file`, 'EACCES')
      try {
        return await opened.handle.readFile('utf8')
      } finally {
        await opened.handle.close()
      }
    },
    readdir: async (p) => fs.readdir(await allowed(p))
  }
}

export function createServerTests(d: { dir: string; configsFile: string; read?: typeof readTestReport }): ServerTests {
  const results = createTestResults({ dir: d.dir })
  const read = d.read ?? readTestReport
  /** Each project's count. A new service starts at its own start time, so a count a computer kept from the Host before
   *  is never taken for this one's. */
  const base = Date.now()
  const counts = new Map<string, number>()
  const move = (root: string): void => void counts.set(root, (counts.get(root) ?? base) + 1)
  const reruns = new Map<string, TestRunResult>()

  return {
    async recordExit(s, cwd) {
      // A rerun's mark is kept past an exit the Host lost sight of, which is not the run's end (main does the same)
      const reran = reruns.get(s.runId)
      if (s.exitCode !== PTY_LOST_SIGHT_EXIT_CODE) reruns.delete(s.runId)
      let stored: RunConfig[]
      try {
        stored = await readStoredRunConfigs(d.configsFile, s.projectPath)
      } catch {
        // A damaged file names no configuration: nothing to keep a result for
        return false
      }
      const config = stored.find((c) => c.id === s.configId)
      const r = await resultOfRun({ status: s, config, cwd, read: (a) => read(a, serverReportFs(s.projectPath)) })
      if (r === null) return false
      await results.record(reran ? { ...r, scope: 'failures' } : r, reran)
      move(s.projectPath)
      return true
    },
    markRerun(runId, result) {
      reruns.set(runId, result)
    },
    async list(root) {
      const stored = await readStoredRunConfigs(d.configsFile, root)
      return results.load(root, reporting(stored))
    },
    async forgetGone(root, before, after) {
      const still = reporting(after)
      const gone = [...reporting(before).keys()].filter((id) => !still.has(id))
      if (gone.length === 0) return
      await Promise.all(gone.map((id) => results.forget(id)))
      move(root)
    },
    seqOf: (root) => counts.get(root) ?? base
  }
}
