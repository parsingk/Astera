// The work of a Task on a paired computer (several-remotes design §11). `remote-work-start` opens the Dispatch and hands it here;
// this driver sends the commit the Task starts from and the order, follows what the remote says of it, and brings the result
// back as a branch of this repository. Only the Host builds one: it is what stays while the app comes and goes.
//
// - The phase in `Dispatch.remote` is written before the first call it needs, and every call may be sent again: the remote
//   answers one key the same way each time. So a lost link and a restart of this Host both go on from what is written.
// - `setState` is never given a state read before an await: the state is read again right before each commit.
// - A remote that does not answer has no deadline: its work may be going on. It is marked, and asked again.
// - A Dispatch closed here owes its remote a stop (remotePlacement.ts stampRemoteWork), told before anything else is asked of
//   that remote. Nothing is taken for a Dispatch that is not open: that is what makes a late result nobody's.
// - The end is the report: `worker_done` through the command a worker uses.
import { candidateCommits, BundleRefused, countCommits, makeBundle, takeBundle } from './commitBundle'
import { revisionSection } from './coordinator'
import { observeStopEnd } from '../cancelTask'
import { answerFor, askedAgain, waitsFor, withAsk, withEvidence } from '../remotePlacement'
import { dropStart, holdStart, startRef, START_REFS } from './startCommit'
import { revisionSectionOf } from '../revise'
import { endedUnproven, gateOrFail, jobOf, type OrchState } from '../state'
import { BREAKS_KEPT, type Dispatch, type Message, type PlacementEvidence, type RemoteWork } from '../types'
import { t, type Lang } from '../../i18n'
import type { MessageKey } from '../../i18n'
import { RemoteError } from '../../remote/client'
import { BUNDLE_MAX, isObjectId, isPieceCount, isSha256, PIECE_BYTES, PLACEMENT_WAIT_MAX, type PlacementOrder, type PlacementReport } from '../../remote/placements'
import { git, gitUserName } from '../../worktrees/git'
import { branchNameFor, candidateName, nameForTask } from '../../worktrees/naming'

type Reply = { status: number; body: unknown }
type Open = Dispatch & { remote: RemoteWork }
type MessageOf = { key: MessageKey; params?: Record<string, string | number> }

/** The files of one key: the bundle that goes out, and the pieces of the one that comes back (host/placements/store.ts). */
export interface RemoteWorkFiles {
  put(key: string, sha256: string, index: number, data: Buffer): Promise<number[]>
  held(key: string, sha256: string): Promise<number[]>
  join(key: string, sha256: string, pieces: number): Promise<string | null>
  dropPieces(key: string): Promise<void>
  saveResult(key: string, parcel: unknown): Promise<void>
  result(key: string): Promise<unknown>
  bundleFile(key: string): Promise<string>
  piece(key: string, index: number, size: number): Promise<Buffer | null>
  drop(key: string): Promise<void>
  keys(): Promise<string[]>
}

export interface RemoteWorksDeps {
  getState(): OrchState
  setState(next: OrchState): Promise<void>
  now(): string
  log(m: string): void
  lang(): Lang
  handle(cmd: string, args: Record<string, unknown>): Promise<Reply>
  /** One call to a remote, over this Host's own link to it (host/remoteLinks.ts). Never throws; a call that does not get there
   *  within the link's own minute answers its error. */
  call(runtimeId: string, cmd: string, args: Record<string, unknown>, o?: { as?: 'person'; timeoutMs?: number }): Promise<Reply | RemoteError>
  /** The Astera a remote said it is when it last answered. */
  versionOf(runtimeId: string): string | undefined
  /** When this computer last reached it, from before this process too; null when that is not known. */
  seenAt(runtimeId: string): Promise<string | null>
  files: RemoteWorkFiles
  /** Whether this process drives the Jobs now: one that does not sends nothing and writes nothing. */
  mayWork(): boolean
  /** Whether this computer's disk takes that many bytes beside what it keeps free. */
  fits?(bytes: number): Promise<boolean>
  /** A remote answers that did not before: Tasks may be waiting for it. */
  onAnswer(): void
  /** How long a remote that does not answer is left before it is asked again. */
  retryMs?: number
}

export interface RemoteWorks {
  start(a: { dispatchId: string }): void
  /** Goes on with whatever the state says is owed or under way. Cheap when nothing is; called on every pass. */
  resume(): void
  /** Whether a remote answers now, which is what a Task's start waits for. One not heard from is asked, and `onAnswer` is
   *  called once it answers. */
  answers(runtimeId: string): boolean
  /** Asks at once what would be asked after the wait: the person mended the link. */
  lookAgain(runtimeId?: string): void
  dispose(): void
  idle(): Promise<void>
}

export const REMOTE_RETRY_MS = 30_000
/** A remote heard from this recently answers. */
const FRESH_MS = 60_000
/** Git packs or unpacks up to 512 MiB before the answer. */
const PACK_MS = 10 * 60_000
const WAIT_CALL_MS = PLACEMENT_WAIT_MAX + 15_000
/** An answer that is no refusal of the work itself (the remote is leaving, a git that failed there) is asked for again this
 *  often before a person is. */
const TRIES = 3
const SUBJECT_MAX = 120
/** A remote that cannot end an attempt yet is asked again after this long, and each time after twice as long, up to the last;
 *  after a day of that it is asked no more. */
const TELL_AGAIN_MS = 5_000
const TELL_AGAIN_MAX = 10 * 60_000
const TELL_FOR_MS = 24 * 3_600_000
/** Two clocks that are this near are the same. */
const CLOCKS_APART_MS = 5_000

const BASE_REF = 'refs/astera/placed'
const takenRef = (dispatchId: string): string => `${BASE_REF}/${dispatchId}`
const isOpen = (d: Dispatch): d is Open => d.remote !== undefined && !d.outcome && !d.endedAt
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const codeOf = (r: Reply): string | undefined => (isRecord(r.body) && typeof r.body.code === 'string' ? r.body.code : undefined)
const saidBy = (r: Reply): string => (isRecord(r.body) && typeof r.body.error === 'string' ? r.body.error : typeof r.body === 'string' ? r.body : `status ${r.status}`)
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** Why the attempt ends without a result, for the person's Gate. */
class Ended extends Error {
  constructor(
    readonly what: 'notStarted' | 'notFetched' | 'stopped',
    readonly reason?: MessageOf | string
  ) {
    super(typeof reason === 'string' ? reason : (reason?.key ?? what))
  }
}
/** The remote did not answer; it is marked already. */
class NoAnswer extends Error {
  constructor(readonly code?: string) {
    super(code ?? 'no answer')
  }
}

const WHY = {
  project: { key: 'jobs.remote.why.project' },
  account: { key: 'jobs.remote.why.account' },
  check: { key: 'jobs.remote.why.check' },
  readOnly: { key: 'jobs.remote.why.readOnly' },
  disk: { key: 'jobs.remote.why.disk' },
  tooBig: { key: 'jobs.remote.why.tooBig', params: { size: BUNDLE_MAX / 1024 / 1024 } }
} as const satisfies Record<string, MessageOf>

/** What the remote said of a refusal, in this app's words where it has some. */
const REFUSALS: Partial<Record<string, MessageOf>> = {
  PLACEMENT_PROJECT: WHY.project,
  PLACEMENT_BASE: WHY.project,
  PLACEMENT_ACCOUNT: WHY.account,
  PLACEMENT_CHECK: WHY.check,
  PLACEMENT_DISK: WHY.disk,
  PLACEMENT_TOO_BIG: WHY.tooBig,
  BUNDLE_TOO_BIG: WHY.tooBig,
  NO_COMMON_COMMIT: WHY.project,
  NO_ROOM: WHY.disk
}

/** What was packed for one order, kept beside the bundle so that a restart sends the same one on. */
interface Parcel {
  projectId: string
  shared: string
  bundle: { sha256: string; bytes: number; commits: number } | null
}
const parcelOf = (v: unknown): Parcel | null =>
  isRecord(v) &&
  typeof v.projectId === 'string' &&
  isObjectId(v.shared) &&
  (v.bundle === null || (isRecord(v.bundle) && isSha256(v.bundle.sha256) && typeof v.bundle.bytes === 'number' && typeof v.bundle.commits === 'number'))
    ? (v as unknown as Parcel)
    : null

/** One more break from `at`, of which the last BREAKS_KEPT are kept and the ones before counted. */
export function withBreak(r: Pick<RemoteWork, 'breaks' | 'breaksDropped'>, at: string): Pick<RemoteWork, 'breaks' | 'breaksDropped'> {
  const breaks = [...(r.breaks ?? []), { at }]
  const dropped = (r.breaksDropped ?? 0) + Math.max(0, breaks.length - BREAKS_KEPT)
  return { breaks: breaks.slice(-BREAKS_KEPT), ...(dropped > 0 ? { breaksDropped: dropped } : {}) }
}

export function createRemoteWorks(d: RemoteWorksDeps): RemoteWorks {
  const { files } = d
  const retryMs = d.retryMs ?? REMOTE_RETRY_MS
  let disposed = false
  const stopped = (): boolean => disposed || !d.mayWork()
  /** When each remote last answered or failed to, in this process. */
  const heard = new Map<string, { at: number; iso?: string; ok: boolean }>()
  /** Attempts being sent or fetched, and loops that watch a remote. */
  const running = new Map<string, Promise<void>>()
  const watches = new Map<string, { keys: string }>()
  const loops = new Set<Promise<void>>()
  const telling = new Map<string, Promise<boolean>>()
  /** Remotes that will be told again once it is time. */
  const waking = new Set<string>()
  /** What a remote does not end yet, by key: since when, how often it said so, the last words, and when it is asked again. */
  const refused = new Map<string, { since: number; times: number; words: string; next: number }>()
  /** Attempts of which a piece went or came that was not there before. */
  const moved = new Set<string>()
  /** Remotes that did not answer when they were to be told, left for a while. */
  const untold = new Set<string>()
  /** The attempts whose answer is on its way, and the last question each had answered. */
  const answering = new Set<string>()
  const taken = new Map<string, string>()
  const looking = new Set<string>()
  /** The remotes asked on because a Task that is ready waits for them. */
  const listening = new Set<string>()
  /** Attempts this process works on, for what is to be cleared once they are over. */
  const known = new Map<string, { root: string; key: string }>()
  let swept = false
  /** How far each key's report was read. */
  const seen = new Map<string, { digest: string; after?: string }>()

  /** Waits that a person who mended the link ends (lookAgain). */
  const waits = new Set<{ runtimeId: string; wake(): void }>()
  const pause = (runtimeId: string, ms = retryMs): Promise<void> =>
    new Promise((resolve) => {
      const w = {
        runtimeId,
        wake: () => {
          clearTimeout(timer)
          waits.delete(w)
          resolve()
        }
      }
      const timer = setTimeout(w.wake, ms)
      timer.unref?.()
      waits.add(w)
    })
  const wake = (runtimeId?: string): void => {
    for (const w of [...waits]) if (runtimeId === undefined || w.runtimeId === runtimeId) w.wake()
  }

  const openAt = (dispatchId: string): Open | undefined => d.getState().dispatches.find((x): x is Open => x.id === dispatchId && isOpen(x))
  const openOn = (runtimeId: string): Open[] => d.getState().dispatches.filter((x): x is Open => isOpen(x) && x.remote.runtimeId === runtimeId)
  /** Writes `f` of each open attempt it is asked about, in one commit, and none when nothing changes. */
  const write = async (which: (x: Open) => boolean, f: (r: RemoteWork) => RemoteWork): Promise<void> => {
    const s = d.getState()
    let changed = false
    const dispatches = s.dispatches.map((x) => {
      if (!isOpen(x) || !which(x)) return x
      const remote = f(x.remote)
      if (remote === x.remote) return x
      changed = true
      return { ...x, remote }
    })
    if (changed) await d.setState({ ...s, dispatches })
  }

  /** One call, with what it says of the link written down. Throws NoAnswer when the remote was not reached. */
  const ask = async (runtimeId: string, cmd: string, args: Record<string, unknown>, o?: { as?: 'person'; timeoutMs?: number }): Promise<Reply> => {
    const r = await d.call(runtimeId, cmd, args, o)
    if (stopped()) throw new NoAnswer()
    const before = heard.get(runtimeId)
    if (r instanceof RemoteError) {
      heard.set(runtimeId, { at: Date.now(), ok: false, ...(before?.iso !== undefined ? { iso: before.iso } : {}) })
      if (before?.ok !== false) d.log(`remote work: ${runtimeId} does not answer (${r.code}): ${r.message}`)
      // What a wait will not mend is named; the rest is a link that is down
      const why = r.code === 'RUNTIME_OFFLINE' || r.code === 'RUNTIME_OUTCOME_UNKNOWN' ? undefined : r.code
      const since = before?.iso ?? (await d.seenAt(runtimeId)) ?? d.now()
      await write(
        (x) => x.remote.runtimeId === runtimeId && (x.remote.lostAt === undefined || x.remote.lostWhy !== why),
        ({ lostWhy: _was, ...rest }) => ({
          ...rest,
          lostAt: rest.lostAt ?? since,
          ...(why !== undefined ? { lostWhy: why } : {}),
          ...(rest.lostAt === undefined ? withBreak(rest, since) : {})
        })
      )
      await silence(runtimeId, { at: since, ...(why !== undefined ? { why } : {}) })
      throw new NoAnswer(r.code)
    }
    heard.set(runtimeId, { at: Date.now(), ok: true, iso: d.now() })
    await write(
      (x) => x.remote.runtimeId === runtimeId && x.remote.lostAt !== undefined,
      ({ lostAt: _at, lostWhy: _why, ...rest }) => ({
        ...rest,
        ...(rest.breaks ? { breaks: rest.breaks.map((b) => (b.backAt === undefined ? { ...b, backAt: d.now() } : b)) } : {})
      })
    )
    await silence(runtimeId, null)
    if (before?.ok !== true) d.onAnswer()
    return r
  }

  /** A Task that is ready has no attempt to be marked on: the remote it waits for is written down by itself, or taken off
   *  again once it answers or none waits for it. */
  const silence = async (runtimeId: string, mark: { at: string; why?: string } | null): Promise<void> => {
    const s = d.getState()
    const marks = s.silentRemotes ?? []
    const was = marks.find((x) => x.runtimeId === runtimeId)
    const is = mark && waitsFor(s, runtimeId) ? { runtimeId, ...mark, at: was?.at ?? mark.at } : undefined
    if (was === undefined ? is === undefined : is !== undefined && was.why === is.why) return
    const { silentRemotes: _was, ...rest } = s
    const next = [...marks.filter((x) => x !== was), ...(is ? [is] : [])]
    await d.setState(next.length > 0 ? { ...rest, silentRemotes: next } : rest)
    resume()
  }

  /** Asks a remote that was written down until it answers, or until no Task waits for it. The loop's own question ends once the
   *  Task has no place to start in, and the mark would stay. */
  const untilHeard = async (runtimeId: string): Promise<void> => {
    const marked = (): boolean => !stopped() && d.getState().silentRemotes?.some((x) => x.runtimeId === runtimeId) === true
    while (marked()) {
      await pause(runtimeId)
      if (!marked()) return
      if (!waitsFor(d.getState(), runtimeId)) return await silence(runtimeId, null)
      if (Date.now() - (heard.get(runtimeId)?.at ?? 0) < retryMs) continue
      try {
        await ask(runtimeId, 'projects-list', {})
      } catch (e) {
        if (!(e instanceof NoAnswer)) throw e
      }
    }
  }

  /** What a refusal means for the attempt: thrown, unless it is one to be asked again. */
  const refusal = (what: 'notStarted' | 'notFetched', runtimeId: string, r: Reply, read: boolean): Error => {
    const code = codeOf(r)
    if (code === 'PLACEMENT_STOPPED') return new Ended('stopped')
    const words = code !== undefined ? REFUSALS[code] : undefined
    if (words) return new Ended(what, words)
    // A Runtime from before this knows none of these commands; one that does refuses a read-only pairing only the changes
    if (r.status === 403 && !read) return new Ended(what, WHY.readOnly)
    if (r.status === 403 || r.status === 501 || r.status === 404)
      return new Ended(what, { key: 'jobs.remote.why.tooOld', params: { version: d.versionOf(runtimeId) ?? '?' } })
    return new Error(saidBy(r))
  }

  /** The attempt is over with no result: the Dispatch is closed and its Task put to a person, in one commit. */
  const giveUp = async (dispatchId: string, end: Ended): Promise<void> => {
    const s = d.getState()
    const x = s.dispatches.find((y): y is Open => y.id === dispatchId && isOpen(y))
    if (!x) return
    const lang = d.lang()
    const reason = typeof end.reason === 'string' ? end.reason : end.reason ? t(lang, end.reason.key, end.reason.params) : ''
    const question = t(lang, `jobs.gate.remote.${end.what}`, { name: x.remote.computer, reason })
    d.log(`remote work: task=${x.taskId} dispatch=${x.id} on ${x.remote.computer} ended: ${end.message}`)
    const closed = { ...s, dispatches: s.dispatches.map((y) => (y.id === x.id ? endedUnproven(y, d.now()) : y)) }
    await d.setState(gateOrFail(closed, x.taskId, question, d.now()))
    resume()
  }

  // Sending

  const orderOf = (x: Open, parcel: Parcel): PlacementOrder | null => {
    const s = d.getState()
    const task = s.tasks.find((y) => y.id === x.taskId)
    const run = s.runs.find((r) => r.id === task?.runId)
    if (!task?.placement || !run) return null
    const { accountIds, checkIds, review } = task.placement
    const convergence = jobOf(s, run)?.convergence
    const revision = revisionSectionOf(s, task)
    return {
      projectId: parcel.projectId,
      base: x.remote.base,
      title: task.title,
      spec: `${task.spec}${revision ? `\n${revisionSection(revision, 'assembled by Astera, do not delete')}` : ''}`,
      accountIds,
      ...(checkIds ? { checkIds } : {}),
      ...(review ? { review } : {}),
      ...(convergence ? { convergence } : {}),
      bundle: parcel.bundle ? { sha256: parcel.bundle.sha256, pieces: Math.ceil(parcel.bundle.bytes / PIECE_BYTES) } : null
    }
  }

  const pack = async (x: Open): Promise<Parcel> => {
    const { key, runtimeId, base } = x.remote
    const kept = parcelOf(await files.result(key))
    if (kept && (kept.bundle === null || (await files.piece(key, 0, 1)) !== null)) return kept
    const r = await ask(runtimeId, 'placements-match', { commits: await candidateCommits(x.cwd, base) })
    if (r.status !== 200) throw refusal('notStarted', runtimeId, r, true)
    const projects = isRecord(r.body) && Array.isArray(r.body.projects) ? r.body.projects.filter(isRecord) : []
    const s = d.getState()
    const run = s.runs.find((y) => y.id === s.tasks.find((k) => k.id === x.taskId)?.runId)
    const chosen = (run && jobOf(s, run))?.computers?.remotes.find((c) => c.runtimeId === runtimeId)?.projectId
    // One registered anew has another id and is the same repository, since it has the commits
    const found = projects.find((p) => p.projectId === chosen) ?? projects[0]
    const has = Array.isArray(found?.commits) ? found.commits.filter(isObjectId) : []
    if (!found || typeof found.projectId !== 'string' || has.length === 0) throw new Ended('notStarted', WHY.project)
    let bundle: Parcel['bundle']
    try {
      bundle = await makeBundle({ root: x.cwd, commit: base, known: has, file: await files.bundleFile(key), ...(d.fits ? { fits: d.fits } : {}) })
    } catch (e) {
      throw e instanceof BundleRefused ? new Ended('notStarted', REFUSALS[e.code] ?? e.message) : e
    }
    const parcel: Parcel = { projectId: found.projectId, shared: has[0], bundle }
    await files.saveResult(key, parcel)
    return parcel
  }

  const upload = async (x: Open, bundle: { sha256: string; bytes: number }, held: unknown): Promise<void> => {
    const { key, runtimeId } = x.remote
    const total = Math.ceil(bundle.bytes / PIECE_BYTES)
    const there = new Set(Array.isArray(held) ? held : [])
    for (let index = 0; index < total; index++) {
      if (there.has(index)) continue
      if (stopped() || !openAt(x.id)) return
      const data = await files.piece(key, index, PIECE_BYTES)
      if (data === null) {
        await files.drop(key)
        throw new Error('the packed commits are not on this disk any more')
      }
      const r = await ask(runtimeId, 'placements-upload', { key, sha256: bundle.sha256, index, total, data: data.toString('base64') })
      if (r.status !== 200) throw refusal('notStarted', runtimeId, r, false)
      moved.add(x.id)
      if (isRecord(r.body) && r.body.started === true) return
    }
  }

  const send = async (x: Open): Promise<void> => {
    const { key, runtimeId, base } = x.remote
    await holdStart(x.cwd, x.id, base)
    for (let round = 0, packedAnew = false; ; round++) {
      const parcel = await pack(x)
      if (stopped() || !openAt(x.id)) return
      const order = orderOf(x, parcel)
      if (!order) throw new Error('its Task or its Run is not in the state')
      const r = await ask(runtimeId, 'placements-start', { key, order }, { timeoutMs: PACK_MS })
      if (r.status === 200) {
        const ids = isRecord(r.body) ? r.body : {}
        const id = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
        await write(
          (y) => y.id === x.id,
          (y) => ({
            ...y,
            phase: 'placed',
            sharedCommit: parcel.shared,
            ...(parcel.bundle ? { sentCommits: parcel.bundle.commits } : {}),
            jobId: id(ids.jobId),
            runId: id(ids.runId),
            taskId: id(ids.taskId)
          })
        )
        await files.drop(key)
        return
      }
      const code = codeOf(r)
      if (code === 'PLACEMENT_PIECES' && parcel.bundle && round < TRIES) {
        await upload(x, parcel.bundle, (r.body as { held?: unknown }).held)
        if (stopped() || !openAt(x.id)) return
      } else if ((code === 'PLACEMENT_BUNDLE' || code === 'PLACEMENT_BASE') && !packedAnew) {
        // What it had when it was asked is gone, or the bytes were damaged on the way
        packedAnew = true
        await files.drop(key)
      } else throw refusal('notStarted', runtimeId, r, false)
    }
  }

  // Taking the result

  const fetchBundle = async (x: Open): Promise<{ file: string; sha256: string } | null> => {
    const { key, runtimeId } = x.remote
    const piece = async (index: number): Promise<{ total: number; sha256: string; bytes: number; data: Buffer } | null> => {
      const r = await ask(runtimeId, 'placements-fetch', { key, index }, { timeoutMs: PACK_MS })
      if (r.status !== 200) throw refusal('notFetched', runtimeId, r, false)
      const b = isRecord(r.body) ? r.body : {}
      if (b.total === 0) return null
      const data = typeof b.data === 'string' ? Buffer.from(b.data, 'base64') : null
      if (!isPieceCount(b.total) || !isSha256(b.sha256) || typeof b.bytes !== 'number' || !data || data.length === 0 || data.length > PIECE_BYTES)
        throw new BundleRefused('BUNDLE_DAMAGED', 'what arrived is no piece of a result')
      return { total: b.total, sha256: b.sha256, bytes: b.bytes, data }
    }
    const first = await piece(0)
    if (!first) return null
    const { total, sha256 } = first
    if (d.fits && !(await d.fits(total * PIECE_BYTES))) throw new Ended('notFetched', WHY.disk)
    await files.put(key, sha256, 0, first.data)
    const there = new Set(await files.held(key, sha256))
    for (let index = 1; index < total; index++) {
      if (there.has(index)) continue
      if (stopped() || !openAt(x.id)) return null
      const next = await piece(index)
      if (next?.sha256 !== sha256) throw new BundleRefused('BUNDLE_DAMAGED', 'the result changed while it was fetched')
      await files.put(key, sha256, index, next.data)
      moved.add(x.id)
    }
    const file = await files.join(key, sha256, total)
    if (file === null) throw new BundleRefused('BUNDLE_DAMAGED', 'pieces of the result are not on this disk')
    return { file, sha256 }
  }

  /** The result's commits under this attempt's own ref, checked. The digest of what they came in and how many they are, or
   *  undefined for none. */
  const bring = async (x: Open, evidence: PlacementEvidence): Promise<{ bundleSha256: string; commits: number } | undefined> => {
    const { base, key } = x.remote
    for (let again = false; ; again = true) {
      try {
        if (!isObjectId(evidence.head) || evidence.base !== base) throw new BundleRefused('BASE_MISMATCH', 'the result is not of this attempt')
        if (evidence.head === base) return undefined
        const got = await fetchBundle(x)
        if (stopped() || !openAt(x.id)) return undefined
        if (!got) throw new BundleRefused('BUNDLE_DAMAGED', 'the result names commits and sent none')
        await takeBundle({ root: x.cwd, file: got.file, sha256: got.sha256, ref: takenRef(x.id), head: evidence.head, base })
        return { bundleSha256: got.sha256, commits: await countCommits(x.cwd, evidence.head, [base]) }
      } catch (e) {
        if (!(e instanceof BundleRefused)) throw e
        d.log(`remote work: the result of dispatch=${x.id} did not check: ${e.message}`)
        await files.dropPieces(key)
        if (again) throw new Ended('notFetched', e.message)
      }
    }
  }

  const at = async (root: string, ref: string): Promise<string | null> => {
    const r = await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: root })
    return r.ok ? r.stdout : null
  }
  /** A name no branch of the repository has, as the branch of a Task's worktree here gets one. */
  const freeName = async (root: string, task: { id: string; title: string }): Promise<string> => {
    const user = await gitUserName(root)
    for (let n = 1; ; n++) {
      const name = branchNameFor(user, candidateName(nameForTask(task), n))
      if ((await at(root, `refs/heads/${name}`)) === null) return name
    }
  }

  const take = async (x: Open): Promise<void> => {
    const { base } = x.remote
    const root = x.cwd
    if (x.remote.result === undefined || x.remote.branch === undefined) {
      const state = x.remote.state
      if (state?.at !== 'done') throw new Error('the result to fetch is not known')
      const brought = await bring(x, state.evidence)
      const task = d.getState().tasks.find((y) => y.id === x.taskId)
      if (stopped() || !openAt(x.id) || !task) return
      const branch = await freeName(root, task)
      const { sharedCommit } = x.remote
      const result: PlacementEvidence = {
        ...state.evidence,
        ...(sharedCommit !== undefined ? { sharedCommit } : {}),
        ...brought
      }
      // Named before it is made: a restart in between makes that one, and no second
      const s = d.getState()
      await d.setState({
        ...s,
        tasks: s.tasks.map((y) => (y.id === x.taskId ? withEvidence(y, result) : y)),
        dispatches: s.dispatches.map((y) => {
          if (y.id !== x.id || !isOpen(y)) return y
          const { state: _state, ...remote } = y.remote
          return { ...y, remote: { ...remote, result, branch, outcome: state.outcome } }
        })
      })
    }
    const mine = openAt(x.id)
    if (!mine?.remote.result || mine.remote.branch === undefined) return
    const { result, outcome = 'failed' } = mine.remote
    let { branch } = mine.remote
    for (;;) {
      const made = await git(['update-ref', `refs/heads/${branch}`, result.head, '0'.repeat(result.head.length)], { cwd: root })
      if (made.ok || (await at(root, `refs/heads/${branch}`)) === result.head) break
      if ((await at(root, `refs/heads/${branch}`)) === null) throw new Error(`git could not make the branch ${branch}: ${made.stderr || made.stdout}`)
      // Somebody made one of that name in between
      branch = await freeName(root, d.getState().tasks.find((y) => y.id === x.taskId) ?? { id: x.taskId, title: branch })
      const name = branch
      await write((y) => y.id === x.id, (y) => ({ ...y, branch: name }))
    }
    // Against the branch the Run was forked from, as a Task's worktree here is (integrateGit.ts forkWorktree)
    const on = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: root })
    const from = on.ok ? await git(['config', '--local', `branch.${on.stdout}.base`], { cwd: root }) : on
    if (from.ok && from.stdout !== '') await git(['config', '--local', `branch.${branch}.base`, from.stdout], { cwd: root })
    const text = (result.report ?? '').trim()
    const first = text.split(/\r?\n/, 1)[0].slice(0, SUBJECT_MAX)
    const r = await d.handle('send', {
      type: 'worker_done',
      taskId: x.taskId,
      dispatchId: x.id,
      outcome,
      subject: first === '' ? (outcome === 'succeeded' ? 'done' : 'failed') : first,
      body: text === '' ? `The worker on ${x.remote.computer} ended without a message.` : text
    })
    if (r.status === 200) return d.log(`remote work: task=${x.taskId} came back from ${x.remote.computer} as ${branch} (${result.head.slice(0, 12)}, from ${base.slice(0, 12)})`)
    if (openAt(x.id)) throw new Error(saidBy(r))
  }

  /** Sends or fetches one attempt until that phase is over, whatever the link does meanwhile. */
  const carry = async (dispatchId: string): Promise<void> => {
    for (let failed = 0; ; ) {
      const x = openAt(dispatchId)
      if (stopped() || !x || x.remote.phase === 'placed') return
      const { runtimeId, phase } = x.remote
      try {
        if (!(await tell(runtimeId))) throw new NoAnswer()
        await (phase === 'sending' ? send(x) : take(x))
        return
      } catch (e) {
        if (stopped()) return
        if (e instanceof Ended) return await giveUp(dispatchId, e)
        if (!(e instanceof NoAnswer)) {
          d.log(`remote work: dispatch=${dispatchId} (${phase}) failed: ${message(e)}`)
          // Only failures with nothing brought in between count: a long transfer may meet a busy disk more than once
          if (moved.delete(dispatchId)) failed = 0
          if (++failed >= TRIES) return await giveUp(dispatchId, new Ended(phase === 'sending' ? 'notStarted' : 'notFetched', message(e)))
        }
        await pause(runtimeId)
      }
    }
  }

  // Watching

  /** When something was said there, by the clock here: `ahead` is how far the one there is ahead. */
  const hereAt = (at: string, ahead: number): string => {
    const then = Date.parse(at)
    if (Number.isNaN(then)) return d.now()
    const by = Math.abs(ahead) < CLOCKS_APART_MS ? then : then - ahead
    return new Date(Math.min(by, Date.parse(d.now()))).toISOString()
  }

  const read = async (r: PlacementReport, ahead: number): Promise<void> => {
    const s = d.getState()
    const x = s.dispatches.find((y): y is Open => isOpen(y) && y.remote.key === r.key && y.remote.phase === 'placed')
    if (!x) return
    const task = s.tasks.find((y) => y.id === x.taskId)
    const news = Array.isArray(r.news) ? r.news : []
    const had = new Set(s.messages.map((m) => m.id))
    // An answer given here was written down here. One given there is told by nothing but this
    const answeredHere = new Set(s.messages.filter((m) => m.type === 'question' && m.answered && (m.answerBody ?? '') !== '').map((m) => m.id))
    const said: Message[] = news
      .filter((n) => !had.has(n.id) && (n.type === 'status' || n.type === 'escalation') && !(n.replyTo !== undefined && answeredHere.has(n.replyTo)))
      .map((n) => ({
        // The remote's own id, so that one read twice is one
        id: n.id,
        runId: task?.runId ?? '',
        type: n.type,
        taskId: x.taskId,
        dispatchId: x.id,
        subject: String(n.subject),
        body: String(n.body),
        answered: false,
        createdAt: hereAt(n.at, ahead)
      }))
    const over = r.state.at === 'stopped' || r.state.at === 'gone'
    // The last session it named stays: a finished one can still be opened there
    const { state: _state, ...rest } = x.remote
    const remote: RemoteWork = {
      ...rest,
      ...(r.state.at === 'done' ? { phase: 'fetching' as const } : {}),
      state: r.state,
      ...(r.jobId !== undefined ? { jobId: r.jobId } : {}),
      ...(r.runId !== undefined ? { runId: r.runId } : {}),
      ...(r.taskId !== undefined ? { taskId: r.taskId } : {}),
      ...(r.sessionId !== undefined ? { sessionId: r.sessionId } : {})
    }
    const told = { ...s, messages: said.length > 0 ? [...s.messages, ...said] : s.messages, dispatches: s.dispatches.map((y) => (y.id === x.id ? { ...y, remote } : y)) }
    await d.setState(withAsk(told, x, r.state, d.now()))
    seen.set(r.key, { digest: r.digest, after: news.at(-1)?.id ?? seen.get(r.key)?.after })
    if (over) await giveUp(x.id, new Ended('stopped'))
    else if (r.state.at === 'done') resume()
  }

  /** Takes an answer given here to the remote that waits for it. */
  const answer = async (dispatchId: string): Promise<void> => {
    for (;;) {
      const x = openAt(dispatchId)
      const given = x && answerFor(d.getState(), x)
      if (stopped() || !x || !given) return
      const { questionId } = given
      try {
        const r = await ask(x.remote.runtimeId, 'placements-answer', { key: x.remote.key, questionId, answer: given.answer }, given.person ? { as: 'person' } : {})
        // Answered there in the meantime, or not asked any more, is as good as taken: what it goes on with says so
        if (r.status === 200 || codeOf(r) === 'PLACEMENT_ANSWERED' || codeOf(r) === 'PLACEMENT_UNKNOWN') {
          taken.set(dispatchId, questionId)
          return
        }
        d.log(`remote work: ${x.remote.runtimeId} did not take the answer to ${questionId}: ${saidBy(r)}`)
        // Not an answer to it: whoever gave it is asked again. The rest is a remote that cannot take one now
        if (r.status === 400 || r.status === 409) return await d.setState(askedAgain(d.getState(), questionId))
      } catch (e) {
        if (!(e instanceof NoAnswer)) throw e
      }
      await pause(x.remote.runtimeId)
    }
  }

  const watch = async (runtimeId: string, me: { keys: string }): Promise<void> => {
    // Another set of keys has a watch of its own: this one ends with the call it waits in, and what that says still counts
    while (!stopped() && watches.get(runtimeId) === me) {
      try {
        if (!(await tell(runtimeId))) throw new NoAnswer()
        const placed = openOn(runtimeId).filter((x) => x.remote.phase === 'placed')
        const keys = placed
          .map(({ remote: { key } }) => ({ key, ...(seen.has(key) ? { seen: seen.get(key)!.digest } : {}), ...(seen.get(key)?.after !== undefined ? { after: seen.get(key)!.after } : {}) }))
        if (keys.length === 0) break
        // One that was lost is asked for an answer at once: a wait in which nothing changes would keep it lost for its length
        const timeoutMs = placed.some((x) => x.remote.lostAt !== undefined) ? 0 : PLACEMENT_WAIT_MAX
        const r = await ask(runtimeId, 'placements-wait', { keys, timeoutMs }, { timeoutMs: WAIT_CALL_MS })
        if (r.status !== 200) throw new Error(saidBy(r))
        const changed = isRecord(r.body) && Array.isArray(r.body.changed) ? (r.body.changed as PlacementReport[]) : []
        // An Astera there that does not say its time has none that is known to differ
        const there = isRecord(r.body) && typeof r.body.now === 'string' ? Date.parse(r.body.now) : NaN
        const ahead = Number.isNaN(there) ? 0 : there - Date.parse(d.now())
        for (const c of changed) if (!stopped()) await read(c, ahead)
      } catch (e) {
        if (!(e instanceof NoAnswer)) d.log(`remote work: ${runtimeId} could not say how its work goes: ${message(e)}`)
        if (stopped()) break
        await pause(runtimeId)
      }
    }
    if (watches.get(runtimeId) === me) watches.delete(runtimeId)
  }

  // Stopping

  /** A remote that is not ready to end `key`: whether it is still to be asked, later. */
  const notYet = (key: string, runtimeId: string, words: string): boolean => {
    const now = Date.now()
    const was = refused.get(key)
    const times = (was?.times ?? 0) + 1
    const since = was?.since ?? now
    if (now - since > TELL_FOR_MS) {
      refused.delete(key)
      d.log(`remote work: ${runtimeId} did not end ${key} for a day and is not asked any more: ${words}`)
      return false
    }
    if (was?.words !== words) d.log(`remote work: ${runtimeId} does not end ${key} yet: ${words}`)
    refused.set(key, { since, times, words, next: now + Math.min(Math.min(retryMs, TELL_AGAIN_MS) * 2 ** (times - 1), TELL_AGAIN_MAX) })
    return true
  }

  /** What the remote is still to be told of attempts that are over. False when it did not answer, and then nothing else is
   *  asked of it. What it is not ready for stays owed, and is asked again ever less often. */
  const tell = (runtimeId: string): Promise<boolean> => {
    const now = telling.get(runtimeId)
    if (now) return now
    const p = (async () => {
      const left = new Set([...refused].filter(([, r]) => r.next > Date.now()).map(([key]) => key))
      for (;;) {
        if (stopped()) return true
        const s = d.getState()
        const owed = s.owedStops?.find((o) => o.runtimeId === runtimeId && !left.has(o.key))
        if (!owed) break
        const { key } = owed
        let over: boolean
        let ended = false
        let mine: Dispatch | undefined
        try {
          // One whose result is here is finished there: only its folder is to go
          mine = s.dispatches.find((x) => x.remote?.key === key)
          const done = mine?.remote?.result !== undefined
          const stop = done ? null : await ask(runtimeId, 'placements-stop', { key })
          // A pairing that may change nothing any more, or an Astera from before this, will never be told
          const deaf = (r: Reply): boolean => r.status === 403 || r.status === 501
          const release = stop === null || stop.status === 200 ? await ask(runtimeId, 'placements-release', { key }) : stop
          over = release.status === 200 || codeOf(release) === 'PLACEMENT_UNKNOWN' || deaf(release)
          // A session a person there keeps open is not over, and nobody here sees its end
          ended = done || (stop?.status === 200 && (stop.body as { sessionLeft?: unknown } | null)?.sessionLeft !== true)
          if (!over) over = !notYet(key, runtimeId, saidBy(release))
          const stays = isRecord(release.body) ? release.body.kept : undefined
          if (typeof stays === 'string') d.log(`remote work: the folder of ${key} on ${mine?.remote?.computer ?? runtimeId} was not removed: ${stays}`)
        } catch (e) {
          if (!(e instanceof NoAnswer)) throw e
          // A pairing that was removed leaves nobody to tell
          if (e.code !== 'RUNTIME_NOT_FOUND') return false
          over = true
        }
        if (!over) {
          left.add(key)
          continue
        }
        refused.delete(key)
        const now = d.getState()
        const next = { ...now, owedStops: now.owedStops?.filter((o) => o.key !== key) }
        // What `tasks cancel` waits for (cancelTask.ts): the end of the work there, seen
        await d.setState((ended && observeStopEnd(next, (x) => x.id === mine?.id)) || next)
      }
      const again = d.getState().owedStops?.flatMap((o) => (o.runtimeId === runtimeId && refused.has(o.key) ? [refused.get(o.key)!.next] : [])) ?? []
      if (again.length > 0 && !waking.has(runtimeId)) {
        waking.add(runtimeId)
        void pause(runtimeId, Math.max(Math.min(...again) - Date.now(), 0)).then(() => {
          waking.delete(runtimeId)
          resume()
        })
      }
      return true
    })().finally(() => telling.delete(runtimeId))
    telling.set(runtimeId, p)
    return p
  }

  /** Everything this repository kept for an attempt that is over but the branch. */
  const clear = async (dispatchId: string, { root, key }: { root: string; key: string }): Promise<void> => {
    seen.delete(key)
    taken.delete(dispatchId)
    await dropStart(root, dispatchId)
    await git(['update-ref', '-d', takenRef(dispatchId)], { cwd: root })
    await files.drop(key)
  }

  /** What a Host that ended in the middle left of attempts that are over: their files, and the refs that held their commits. */
  const sweep = async (s: OrchState): Promise<void> => {
    const open = s.dispatches.filter(isOpen)
    for (const key of await files.keys()) if (!open.some((x) => x.remote.key === key)) await files.drop(key)
    const roots = new Set(s.dispatches.flatMap((x) => (x.remote ? [x.cwd] : [])))
    for (const root of roots) {
      const r = await git(['for-each-ref', '--format=%(refname)', START_REFS, BASE_REF], { cwd: root })
      const over = r.ok ? r.stdout.split('\n').filter((ref) => s.dispatches.some((x) => x.remote && !isOpen(x) && (ref === startRef(x.id) || ref === takenRef(x.id)))) : []
      for (const ref of over) await git(['update-ref', '-d', ref], { cwd: root })
    }
  }

  const track = (p: Promise<void>, what: string): void => {
    const mine: Promise<void> = p.catch((e) => d.log(`remote work: ${what} ended with an error: ${message(e)}`)).finally(() => loops.delete(mine))
    loops.add(mine)
  }

  function resume(): void {
    if (stopped()) return
    const s = d.getState()
    const open = s.dispatches.filter(isOpen)
    const owed = new Set((s.owedStops ?? []).map((o) => o.runtimeId))
    if (!swept) {
      swept = true
      track(sweep(s), 'clearing what an earlier Host left')
    }
    for (const { runtimeId } of s.silentRemotes ?? []) {
      if (listening.has(runtimeId)) continue
      listening.add(runtimeId)
      track(untilHeard(runtimeId).finally(() => listening.delete(runtimeId)), `waiting for ${runtimeId}`)
    }
    if (open.length === 0 && owed.size === 0 && known.size === 0) return
    for (const [id, k] of [...known])
      if (!open.some((x) => x.id === id) && !running.has(id)) {
        known.delete(id)
        track(clear(id, k), `clearing dispatch=${id}`)
      }
    for (const x of open) {
      known.set(x.id, { root: x.cwd, key: x.remote.key })
      if (x.remote.phase === 'placed' || running.has(x.id)) continue
      running.set(
        x.id,
        carry(x.id)
          .catch((e) => d.log(`remote work: dispatch=${x.id} ended with an error: ${message(e)}`))
          .finally(() => {
            running.delete(x.id)
            moved.delete(x.id)
            resume()
          })
      )
    }
    for (const x of open) {
      const given = answerFor(d.getState(), x)
      if (!given || answering.has(x.id) || taken.get(x.id) === given.questionId) continue
      answering.add(x.id)
      track(answer(x.id).finally(() => answering.delete(x.id)), `answering ${x.id}`)
    }
    for (const runtimeId of new Set(open.filter((x) => x.remote.phase === 'placed').map((x) => x.remote.runtimeId))) {
      const keys = open.flatMap((x) => (x.remote.runtimeId === runtimeId && x.remote.phase === 'placed' ? [x.remote.key] : [])).sort().join()
      if (watches.get(runtimeId)?.keys === keys) continue
      const me = { keys }
      watches.set(runtimeId, me)
      track(watch(runtimeId, me), `watching ${runtimeId}`)
    }
    for (const runtimeId of owed) {
      if (telling.has(runtimeId) || untold.has(runtimeId)) continue
      track(
        tell(runtimeId).then(async (told) => {
          if (told) return
          untold.add(runtimeId)
          await pause(runtimeId)
          untold.delete(runtimeId)
          resume()
        }),
        `telling ${runtimeId}`
      )
    }
  }

  return {
    start({ dispatchId }) {
      d.log(`remote work: dispatch=${dispatchId} is on its way`)
      resume()
    },
    resume,
    answers(runtimeId) {
      const h = heard.get(runtimeId)
      const age = h ? Date.now() - h.at : Infinity
      if (h?.ok && age < FRESH_MS) return true
      if (stopped() || looking.has(runtimeId) || (h?.ok === false && age < retryMs)) return false
      looking.add(runtimeId)
      // Whatever it answers, it answered
      const asked = ask(runtimeId, 'projects-list', {}).then(
        () => d.onAnswer(),
        () => {}
      )
      track(asked.finally(() => looking.delete(runtimeId)), `asking ${runtimeId}`)
      return false
    },
    lookAgain(runtimeId) {
      for (const [id, h] of heard) if ((runtimeId === undefined || id === runtimeId) && !h.ok) heard.set(id, { ...h, at: 0 })
      wake(runtimeId)
      d.onAnswer()
    },
    dispose() {
      disposed = true
      wake()
    },
    async idle() {
      while (running.size > 0 || loops.size > 0) await Promise.all([...running.values(), ...loops])
    }
  }
}
