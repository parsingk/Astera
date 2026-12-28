// A server project's test results (server runs design §5.10, §5.11): `tests-list` asked when the project changes, when
// the count or the stored list the runs' watch names moves (a run left a result, a save let some go, a configuration
// was renamed or deleted), when the person refreshes, and again a while after a read that got nothing.
import { useCallback, useEffect, useState } from 'react'
import type { TestRunResult } from '../../../core/tests/model'
import { remoteCall } from '../lib/remoteSessions'
import { linkUsable, serverLinkOf } from '../lib/serverLinks'
import { createServerRunsLoop, type ServerRunsAnswer } from '../lib/serverRuns'
import type { RemoteRoot } from '../lib/workspaceRoot'

/** How long after a read that got nothing it is asked again: the Tests tab has no refresh button, and a link that
 *  dropped between a new count and its read names no new count when it is back. */
const SERVER_TESTS_RETRY_MS = 10_000

export interface ServerTestsView {
  /** Undefined while the first answer comes; what was last shown when a read fails. */
  results: TestRunResult[] | undefined
  refresh(): void
}

export function useServerTests(root: RemoteRoot | null, o: { enabled: boolean; seq: number | undefined; revision: string | null | undefined }): ServerTestsView {
  const runtimeId = o.enabled ? (root?.runtimeId ?? null) : null
  const projectId = root?.projectId ?? null
  const [results, setResults] = useState<TestRunResult[] | undefined>(undefined)
  const [ask, setAsk] = useState(0)

  useEffect(() => {
    setResults(undefined)
  }, [runtimeId, projectId])

  // Only the latest read's answer is shown: one for a project left behind, or older than a newer read, is dropped
  useEffect(() => {
    if (runtimeId === null || projectId === null) return
    let over = false
    let again: ReturnType<typeof setTimeout> | undefined
    void remoteCall(runtimeId, 'tests-list', { root: projectId })
      .catch(() => null)
      .then((r) => {
        if (over) return
        if (r?.status === 200) setResults((r.body as { results: TestRunResult[] }).results)
        else {
          setResults((prev) => prev ?? [])
          again = setTimeout(() => setAsk((n) => n + 1), SERVER_TESTS_RETRY_MS)
        }
      })
    return () => {
      over = true
      if (again !== undefined) clearTimeout(again)
    }
  }, [runtimeId, projectId, o.seq, o.revision, ask])

  return { results, refresh: useCallback(() => setAsk((n) => n + 1), []) }
}

/** The count and the stored list's revision a project's runs watch names. */
export interface ServerTestsWake {
  seq: number | undefined
  revision: string | null | undefined
}

/** The watch of a project whose results are read while no Run tab watches it (the Problems list's server project apart
 *  from the Run tab's, design §5.11): its own `consoles-watch`, while enabled, so its rows change with no click. */
export function useServerTestsWake(root: RemoteRoot | null, enabled: boolean): ServerTestsWake {
  const runtimeId = enabled ? (root?.runtimeId ?? null) : null
  const projectId = root?.projectId ?? null
  const [wake, setWake] = useState<ServerTestsWake>({ seq: undefined, revision: undefined })
  useEffect(() => {
    setWake({ seq: undefined, revision: undefined })
    if (runtimeId === null || projectId === null) return
    const l = createServerRunsLoop({
      watch: async (cursor) => {
        const r = await remoteCall(runtimeId, 'consoles-watch', { root: projectId, wait: 25_000, ...(cursor !== undefined ? { cursor } : {}) }).catch(() => null)
        return r?.status === 200 ? (r.body as ServerRunsAnswer) : null
      },
      linkUp: () => linkUsable(serverLinkOf(runtimeId)),
      paused: () => document.hidden,
      onAnswer: (a) => setWake((w) => (w.seq === a.testsSeq && w.revision === a.configs?.revision ? w : { seq: a.testsSeq, revision: a.configs?.revision })),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms))
    })
    return () => l.stop()
  }, [runtimeId, projectId])
  return wake
}
