// The Host's completion check plugins (plugin Phase 5 C1, C2, C5, C7), as the checks and the early refusals reach them:
// every installed plugin with whether its manifest names `completion-check` and whether it is enabled, and a check asked
// of one through the runtime's request with CHECK_TIMEOUT_MS, the command checks' own limit. What it answers is checked
// and cut (checkAnswerOf); a plugin missing, not running, throwing, answering late or answering nonsense is an `error`
// answer saying why, never a rejection: the check runner reads that as a check that could not be made (C9).
//
// **A plugin still coming up is waited for, a while** (5a final review M1): a Host that has just started is starting its
// plugins as its sweep re-drives the checks a restart interrupted, and a check asked at once would put a question to a
// person over Astera's own restart.
//
// **The folder's commit is read at each ask** (PE-B part 2): it is the input's `head`, and an answer naming a
// `revision` is judged against it and against whether the folder holds changes in no commit (judgeRevision), so a
// result for other code never lets a Task pass. Both the Host's checks and the app's (`checks-plugin-run`) come here.
import type { CompletionChecksDeps } from '../core/orchestration/command'
import { checkAnswerOf, judgeRevision, pluginCheckMissing, revisionMatches, spokenLimit, unavailable, type CompletionCheckInput, type PluginCheckAnswer } from '../core/orchestration/pluginChecks'
import { CHECK_TIMEOUT_MS } from '../core/orchestration/types'
import type { PluginManager } from './plugins/manager'
import { PluginRequestFailed, type PluginRuntime } from './plugins/runtime'
import { folderClean, folderHead } from './folderCommit'

/** How long a check waits for its plugin to come up: a start, or a restart's backoff, is seconds. */
export const PLUGIN_START_WAIT_MS = 60_000
const POLL_MS = 500

type View = Record<string, unknown>

/** Whether an enabled plugin is on its way to running: starting, or not started yet (an enabled plugin with nothing
 *  holding it back reads `stopped` until the Host's start reaches it). One held back says why, in `reason`. */
const comingUp = (v: View): boolean => v.enabled === true && (v.status === 'starting' || (v.status === 'stopped' && v.reason === undefined))

export function hostCompletionChecks(d: {
  manager: Pick<PluginManager, 'listNow'>
  runtime: Pick<PluginRuntime, 'request'>
  /** The longest a call may take, and its limit when the caller names none: CHECK_TIMEOUT_MS. */
  timeoutMs?: number
  /** The folder's commit and whether it holds changes in no commit (PE-B part 2): folderCommit.ts's by default. */
  readHead?: (root: string) => Promise<string | null>
  readClean?: (root: string) => Promise<boolean | null>
  /** Test seams: PLUGIN_START_WAIT_MS and the poll between looks. */
  startWaitMs?: number
  pollMs?: number
}): CompletionChecksDeps {
  const timeoutMs = d.timeoutMs ?? CHECK_TIMEOUT_MS
  const startWaitMs = d.startWaitMs ?? PLUGIN_START_WAIT_MS
  const pollMs = d.pollMs ?? POLL_MS
  const readHead = d.readHead ?? folderHead
  const readClean = d.readClean ?? folderClean
  /** The installed plugins as the manager shows them, or null when it cannot. */
  const views = async (): Promise<View[] | null> => {
    const r = await d.manager.listNow().catch(() => null)
    if (r === null || r.status !== 200) return null
    return ((r.body as { plugins?: unknown }).plugins ?? []) as View[]
  }
  const pluginOf = (v: View) => {
    const id = String(v.id)
    return {
      id,
      displayName: typeof v.displayName === 'string' ? v.displayName : id,
      check: Array.isArray(v.capabilities) && v.capabilities.includes('completion-check'),
      enabled: v.enabled === true
    }
  }
  /** The plugin's view, once it is no longer coming up or the wait is over; null when the list cannot be read. */
  const settled = async (plugin: string): Promise<{ listed: boolean; view: View | undefined }> => {
    const deadline = Date.now() + startWaitMs
    for (;;) {
      const vs = await views()
      const view = vs?.find((v) => String(v.id) === plugin)
      if (vs === null || view === undefined || !comingUp(view) || Date.now() >= deadline) return { listed: vs !== null, view }
      await new Promise((r) => setTimeout(r, pollMs))
    }
  }
  const ask = async (plugin: string, given: CompletionCheckInput, limit: number): Promise<PluginCheckAnswer> => {
    const { listed, view } = await settled(plugin)
    const found = view ? pluginOf(view) : undefined
    const name = found?.displayName ?? plugin
    // A list that could not be read judges nothing: the plugin is asked, and the runtime says if it does not run
    const missing = listed ? pluginCheckMissing(plugin, found) : null
    if (missing !== null) return { name, ...unavailable(missing) }
    // **The folder's commit as it is now** (PE-B part 2): what the state recorded may be older, or missing for a lifecycle
    // Task or a check listed first, so it is never sent; one that cannot be read is left out
    const root = given.workspace.root
    const head = await readHead(root).catch(() => null)
    const { head: _recorded, ...workspace } = given.workspace
    const input: CompletionCheckInput = { ...given, workspace: { ...workspace, ...(head !== null ? { head } : {}) } }
    try {
      const answer = checkAnswerOf(await d.runtime.request(plugin, 'completionCheck.run', { input }, limit))
      // Whether the folder holds changes in no commit decides only a pass or a failure naming its HEAD: read only then,
      // so a pending check's asks every few seconds do not walk a large repository each time. HEAD is read again beside
      // it (final review m3): a commit that landed in a shared folder during the call is the one the answer is judged by
      const decides = (answer.status === 'passed' || answer.status === 'failed') && answer.revision !== undefined && revisionMatches(answer.revision, head)
      if (!decides) return { name, ...judgeRevision(answer, { head, clean: null }) }
      const [now, clean] = await Promise.all([readHead(root).catch(() => null), readClean(root).catch(() => null)])
      return { name, ...judgeRevision(answer, { head: now, clean }) }
    } catch (e) {
      const reason =
        e instanceof PluginRequestFailed && e.status === 504
          ? `${plugin} did not answer within ${spokenLimit(limit)}`
          : e instanceof Error
            ? e.message
            : String(e)
      return { name, ...unavailable(reason) }
    }
  }
  /** The checks being asked now, by plugin, Task and folder (5a final review M7): an app that leaves mid-check, and this
   *  Host's sweep asking again for the same Task, join one question rather than ask a plugin (one that starts CI, say)
   *  twice. Once it has answered, the next ask is a new question: a retry, a new round. */
  const inFlight = new Map<string, Promise<PluginCheckAnswer>>()
  return {
    plugins: async () => (await views())?.map(pluginOf) ?? null,
    run: (plugin, input, opts) => {
      const key = JSON.stringify([plugin, input.taskId, input.workspace.root])
      const joined = inFlight.get(key)
      if (joined) return joined
      // The limit the round has left for this call (PE-B part 2), never past the check's own
      const limit = Math.min(opts?.timeoutMs ?? timeoutMs, timeoutMs)
      const asked = ask(plugin, input, limit).finally(() => inFlight.delete(key))
      inFlight.set(key, asked)
      return asked
    }
  }
}
