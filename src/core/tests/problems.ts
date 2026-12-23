// A test result's rows in the Problems list (Phase 3 Part 2), made once for this computer's results (main/problems.ts,
// which adds the file-changed marks) and a server's (the app's server Problems list, server runs design §5.11, which has
// none). No `node:path`: the renderer imports this file, and a server's path is joined with the server's separator.
import type { Diagnostic } from '../problems/diagnostic'
import type { TestRunResult } from './model'

/** A case's file under the run's folder, with the separator of that folder's own system: an absolute POSIX folder
 *  starts with a slash (and may hold a backslash in a name), a Windows one with a drive or a share. Shared with the Tests
 *  tab's "열기" (renderer/lib/testTree.ts). */
export function underRunFolder(cwd: string, file: string): string {
  const posix = cwd.startsWith('/')
  const sep = posix ? '/' : '\\'
  return `${cwd.replace(posix ? /\/+$/ : /[\\/]+$/, '')}${sep}${file.split('/').join(sep)}`
}

/**
 * One row per failed or errored case of each result, only from a result that is its run's own: none from a stale
 * report, a stopped run, or a report that could not be read. A case's file is relative to the run's folder, inside it
 * (the parsers drop any other); `abs` is that file, absolute, for a caller that marks rows whose file changed since. No
 * Task, so no `origin`: its fix is a new Job draft.
 */
export function testFailureRows(results: readonly TestRunResult[]): Array<{ d: Diagnostic; abs?: string }> {
  const rows: Array<{ d: Diagnostic; abs?: string }> = []
  for (const r of results) {
    if (r.stale || r.outcome === 'stopped' || r.outcome === 'unknown') continue
    for (const c of r.cases) {
      if (c.status !== 'failed' && c.status !== 'errored') continue
      const words = (c.failure?.message ?? '').split('\n')[0].trim()
      const file = c.failure?.file ?? c.file
      const abs = file !== undefined ? underRunFolder(r.cwd, file) : undefined
      rows.push({
        d: {
          schemaVersion: 1,
          id: `test:${r.configId}:${c.id}`,
          source: { kind: 'test', id: r.configId, label: r.configName },
          severity: 'error',
          message: `${[...c.suite, c.name].join(' > ')}${words !== '' ? `: ${words}` : ''}`,
          ...(abs !== undefined ? { path: abs } : {}),
          ...(abs !== undefined && c.failure?.line !== undefined ? { line: c.failure.line } : {}),
          producedAt: r.endedAt
        },
        ...(abs !== undefined ? { abs } : {})
      })
    }
  }
  return rows
}
