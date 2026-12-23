// A server project's test results (server runs design §5.10, §5.11): `tests-list` asked when the project changes, when
// the count the runs' watch names moves (a run left a result, a save let some go), and when the person refreshes.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TestRunResult } from '../../../core/tests/model'
import { remoteCall } from '../lib/remoteSessions'
import type { RemoteRoot } from '../lib/workspaceRoot'

export interface ServerTestsView {
  /** Undefined while the first answer comes; what was last shown when a read fails. */
  results: TestRunResult[] | undefined
  refresh(): void
}

export function useServerTests(root: RemoteRoot | null, o: { enabled: boolean; seq: number | undefined }): ServerTestsView {
  const runtimeId = o.enabled ? (root?.runtimeId ?? null) : null
  const projectId = root?.projectId ?? null
  const [results, setResults] = useState<TestRunResult[] | undefined>(undefined)
  const [ask, setAsk] = useState(0)
  /** The reads asked: only the latest one's answer is shown, so an answer for a project left behind is dropped. */
  const asked = useRef(0)

  useEffect(() => {
    setResults(undefined)
  }, [runtimeId, projectId])

  useEffect(() => {
    const n = ++asked.current
    if (runtimeId === null || projectId === null) return
    void remoteCall(runtimeId, 'tests-list', { root: projectId })
      .catch(() => null)
      .then((r) => {
        if (asked.current !== n) return
        if (r?.status === 200) setResults((r.body as { results: TestRunResult[] }).results)
        else setResults((prev) => prev ?? [])
      })
  }, [runtimeId, projectId, o.seq, ask])

  return { results, refresh: useCallback(() => setAsk((n) => n + 1), []) }
}
