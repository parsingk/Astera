// A server project's runs and run configurations for the Run tab (server runs design §5.8): the configurations read on
// project change and after a save, one waiting loop for the runs (lib/serverRuns.ts), and the ▶ this computer pressed
// followed until its run starts (selected) or it fails (a toast).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Jdk, PythonInterpreter, RunConfig, RunStatus } from '../../../core/types'
import type { RunContext } from '../../../core/run/build'
import { useI18n } from '../i18n/I18nProvider'
import { remoteCall } from '../lib/remoteSessions'
import { linkUsable, serverLinkOf, useServerLink } from '../lib/serverLinks'
import { configsKeyOf, createServerRunsLoop, endedWithHost, followLaunch, runStatusOf, serverRefusal, type ServerConfigsSave, type ServerRunRow, type ServerRunsAnswer, type ServerRunsLoop } from '../lib/serverRuns'
import { toast } from '../lib/toast'
import type { RemoteRoot } from '../lib/workspaceRoot'
import type { RerunScope, RerunWhy } from '../../../core/tests/model'
import { rerunNote } from '../lib/testTree'

/** `run-configs-get`'s answer (host/runs/configs.ts). */
export interface ServerConfigsAnswer {
  configs: RunConfig[]
  /** Stored configurations this computer may run but not change (the Docker ones). */
  readOnlyIds: string[]
  revision: string
  context: RunContext
  isSpringBoot: boolean
  isPythonProject: boolean
  appAttached: boolean
  hasDockerfile: boolean
}

export type { ServerConfigsSave }

export interface ServerRunsView {
  configs: ServerConfigsAnswer | null
  /** Why the last read of the configurations got none (a code, or OFFLINE); null after one that did. */
  configsRefused: string | null
  runs: RunStatus[]
  rows: ServerRunRow[]
  offline: boolean
  start(configId: string): Promise<void>
  stop(runId: string): void
  dismiss(runId: string): void
  /** The configurations read again; the answer, or null when the server did not give one. */
  reloadConfigs(): Promise<ServerConfigsAnswer | null>
  saveConfigs(configs: RunConfig[]): Promise<ServerConfigsSave>
  helpers(): Promise<{ jdks: Jdk[]; pythonInterpreters: PythonInterpreter[]; dotnetProjects: string[] }>
  selected: string | null
  select(runId: string | null): void
  /** The project's test results count, as the last watch answer named it (server runs design §5.10). */
  testsSeq: number | undefined
  /** The stored list's revision the last watch answer named: it moves when a configuration is saved, renamed or deleted. */
  configsRevision: string | null | undefined
  /** A configuration run again from the Tests tab, whole or only its failures; followed as a ▶ is. */
  rerunTests(configId: string, failuresOnly: boolean): Promise<void>
  /** The launches this window started (a ▶ or a rerun), by their ids. */
  ownLaunches: ReadonlySet<string>
}

const codeOf = (body: unknown): string | undefined =>
  body !== null && typeof body === 'object' && typeof (body as { code?: unknown }).code === 'string' ? (body as { code: string }).code : undefined
const errorOf = (body: unknown): string =>
  body !== null && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string' ? (body as { error: string }).error : ''

export function useServerRuns(root: RemoteRoot | null, o: { enabled: boolean }): ServerRunsView {
  const { t, lang } = useI18n()
  const [configs, setConfigs] = useState<ServerConfigsAnswer | null>(null)
  const [configsRefused, setConfigsRefused] = useState<string | null>(null)
  const [answer, setAnswer] = useState<ServerRunsAnswer | null>(null)
  /** The runs a restarted Host took along, kept on screen ended until dismissed (endedWithHost). */
  const [gone, setGone] = useState<ServerRunRow[]>([])
  /** How far the server's clock runs ahead of this one, as of its last answer. */
  const [lead, setLead] = useState(0)
  const last = useRef<ServerRunsAnswer | null>(null)
  /** What the last read of the configurations said of them (configsKeyOf), and what a watch last asked a read for. */
  const seen = useRef<string | null>(null)
  const tried = useRef<string | null>(null)
  const refused = useRef<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const link = useServerLink(root?.runtimeId ?? null)
  const runtimeId = o.enabled ? (root?.runtimeId ?? null) : null
  const projectId = root?.projectId ?? null
  /** The project the hook is on now: an answer for one it left is dropped. */
  const current = useRef<string | null>(null)
  const loop = useRef<ServerRunsLoop | null>(null)
  /** The launches this computer pressed and still follows. */
  const held = useRef<Array<{ launchId: string; focused?: string; failed?: true }>>([])
  /** Every launch this window got back from a start or a rerun, for as long as the window lives: what tells a run
   *  this window started from one another client did (remote preview design §7.7). A state, so what reads it runs
   *  again when a launch's answer comes after its row. Never emptied: a launch id is not used again. */
  const [own, setOwn] = useState<ReadonlySet<string>>(() => new Set())
  const tRef = useRef(t)
  tRef.current = t

  const reloadConfigs = useCallback(async (): Promise<ServerConfigsAnswer | null> => {
    if (runtimeId === null || projectId === null) return null
    const key = `${runtimeId}\n${projectId}`
    const r = await remoteCall(runtimeId, 'run-configs-get', { root: projectId }).catch(() => null)
    if (current.current !== key) return null
    const refuse = (why: string | null): void => {
      refused.current = why
      setConfigsRefused(why)
    }
    if (r?.status !== 200) {
      refuse(r === null ? 'OFFLINE' : (codeOf(r.body) ?? String(r.status)))
      return null
    }
    const answer = r.body as ServerConfigsAnswer
    seen.current = configsKeyOf(answer)
    refuse(null)
    setConfigs(answer)
    return answer
  }, [runtimeId, projectId])

  useEffect(() => {
    setConfigs(null)
    setConfigsRefused(null)
    setAnswer(null)
    setSelected(null)
    held.current = []
    setGone([])
    last.current = null
    seen.current = null
    tried.current = null
    refused.current = null
    if (runtimeId === null || projectId === null) {
      current.current = null
      return
    }
    const key = `${runtimeId}\n${projectId}`
    current.current = key
    void reloadConfigs()
    const l = createServerRunsLoop({
      watch: async (cursor) => {
        const r = await remoteCall(runtimeId, 'consoles-watch', { root: projectId, wait: 25_000, ...(cursor !== undefined ? { cursor } : {}) }).catch(() => null)
        return r?.status === 200 ? (r.body as ServerRunsAnswer) : null
      },
      linkUp: () => linkUsable(serverLinkOf(runtimeId)),
      paused: () => document.hidden,
      onAnswer: (a) => {
        if (current.current !== key) return
        const ended = endedWithHost(last.current, a)
        if (ended.length > 0) setGone((g) => [...g, ...ended])
        last.current = a
        setAnswer(a)
        if (a.now !== undefined) setLead(a.now - Date.now())
        // The list moved on the server (another computer saved, its app attached or let go), or this computer's own read
        // got none: read it again, once per state the watch names, and again after a read that reached nobody
        if (a.configs !== undefined) {
          const k = configsKeyOf(a.configs)
          if (k !== seen.current && k !== tried.current) {
            tried.current = k
            void reloadConfigs().then((got) => {
              if (got === null && refused.current === 'OFFLINE') tried.current = null
            })
          }
        }
        held.current = held.current.filter((h) => {
          const f = followLaunch(h, a)
          if (f.select !== undefined) {
            h.focused = f.select
            setSelected(f.select)
          }
          if (f.failed) {
            h.failed = true
            toast.error(tRef.current('serverRun.launchFailed', { name: f.failed.configName, reason: f.failed.reason }))
          }
          return !f.done
        })
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms))
    })
    loop.current = l
    return () => {
      l.stop()
      if (loop.current === l) loop.current = null
    }
  }, [runtimeId, projectId, reloadConfigs])

  const start = useCallback(
    async (configId: string): Promise<void> => {
      if (runtimeId === null || projectId === null) return
      const r = await remoteCall(runtimeId, 'consoles-start', { root: projectId, config: configId, lang }).catch(() => null)
      const name = configs?.configs.find((c) => c.id === configId)?.name ?? configId
      if (r?.status === 200) {
        const { launchId, firstRunId } = r.body as { launchId: string; firstRunId: string }
        held.current.push({ launchId })
        setOwn((prev) => new Set(prev).add(launchId))
        setSelected(firstRunId)
        loop.current?.now()
        return
      }
      toast.error(
        serverRefusal(r === null ? 'OFFLINE' : codeOf(r.body), t) ??
          t('serverRun.launchFailed', { name, reason: errorOf(r?.body) || String(r?.status) })
      )
    },
    [runtimeId, projectId, configs, t, lang]
  )

  const rerunTests = useCallback(
    async (configId: string, failuresOnly: boolean): Promise<void> => {
      if (runtimeId === null || projectId === null) return
      const r = await remoteCall(runtimeId, 'tests-rerun', { root: projectId, config: configId, failures: failuresOnly, lang }).catch(() => null)
      if (r?.status === 200) {
        const { launchId, firstRunId, scope, why } = r.body as { launchId: string; firstRunId: string; scope: RerunScope; why?: RerunWhy }
        held.current.push({ launchId })
        setOwn((prev) => new Set(prev).add(launchId))
        setSelected(firstRunId)
        loop.current?.now()
        // As on this computer: the toast says when it narrowed less than the failures
        const note = failuresOnly ? rerunNote(scope, why) : null
        if (note !== null) toast.info(t(note))
        return
      }
      toast.error(
        serverRefusal(r === null ? 'OFFLINE' : codeOf(r.body), t) ??
          t('tests.rerunFailed', { error: errorOf(r?.body) || String(r?.status) })
      )
    },
    [runtimeId, projectId, t, lang]
  )

  const stop = useCallback(
    (runId: string): void => {
      if (runtimeId === null) return
      void remoteCall(runtimeId, 'consoles-stop', { id: runId })
        .catch(() => null)
        .then(() => loop.current?.now())
    },
    [runtimeId]
  )

  const dismiss = useCallback(
    (runId: string): void => {
      if (runtimeId === null) return
      if (selected === runId) setSelected(null)
      // One a restarted Host took along is this computer's alone to let go
      setGone((g) => g.filter((r) => r.runId !== runId))
      void remoteCall(runtimeId, 'consoles-dismiss', { id: runId })
        .catch(() => null)
        .then(() => loop.current?.now())
    },
    [runtimeId, selected]
  )

  const saveConfigs = useCallback(
    async (list: RunConfig[]): Promise<ServerConfigsSave> => {
      if (runtimeId === null || projectId === null || configs === null) return { refused: 'OFFLINE' }
      const r = await remoteCall(runtimeId, 'run-configs-set', { root: projectId, revision: configs.revision, configs: list }).catch(() => null)
      if (r === null) return { refused: 'OFFLINE' }
      const body = r.body as { ok?: boolean; errors?: Extract<ServerConfigsSave, { errors: unknown }>['errors'] }
      if (r.status === 200 && body.ok === true) {
        await reloadConfigs()
        return 'ok'
      }
      if (r.status === 200 && body.ok === false) return { errors: body.errors ?? [] }
      const code = codeOf(r.body)
      if (code === 'CONFIGS_CHANGED') return 'changed'
      return { refused: code ?? String(r.status) }
    },
    [runtimeId, projectId, configs, reloadConfigs]
  )

  const helpers = useCallback(async (): Promise<{ jdks: Jdk[]; pythonInterpreters: PythonInterpreter[]; dotnetProjects: string[] }> => {
    const none = { jdks: [], pythonInterpreters: [], dotnetProjects: [] }
    if (runtimeId === null || projectId === null) return none
    const r = await remoteCall(runtimeId, 'run-configs-helpers', { root: projectId }).catch(() => null)
    return r?.status === 200 ? (r.body as typeof none) : none
  }, [runtimeId, projectId])

  const rows = useMemo(() => [...(answer?.runs ?? []), ...gone], [answer, gone])
  const runs = useMemo(
    () => (root === null ? [] : rows.map((row) => runStatusOf(row, { path: root.path, projectName: root.projectName }, lead))),
    [rows, root, lead]
  )
  return {
    configs,
    configsRefused,
    runs,
    rows,
    offline: runtimeId !== null && link.down,
    start,
    stop,
    dismiss,
    reloadConfigs,
    saveConfigs,
    helpers,
    selected,
    select: setSelected,
    testsSeq: answer?.testsSeq,
    configsRevision: answer?.configs?.revision,
    rerunTests,
    ownLaunches: own
  }
}
