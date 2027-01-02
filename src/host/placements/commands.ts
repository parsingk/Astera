// The work orders of a paired computer (several-remotes design §8, §10): asked for by a Job's Host there, answered by this one.
// An order becomes a small Job of this computer, driven by its own loop like any other, and what is answered of it is read
// from the state each time. One key names one piece of work for good: asked twice it is started once, and whoever knows it
// may ask, since only the computer that made it does.
import os from 'node:os'
import path from 'node:path'
import { GIB } from '../../core/remote/overview'
import type { Hold } from '../../core/remote/limits'
import {
  CANDIDATES_MAX,
  isObjectId,
  isPieceCount,
  isPlacementKey,
  isSha256,
  PIECE_BYTES,
  PLACEMENT_CONTROLS,
  PLACEMENT_READS,
  PLACEMENT_WAIT_MAX,
  placementOrderOf,
  type PlacementRefusal,
  type PlacementReport
} from '../../core/remote/placements'
import type { ControllerPrincipal } from '../../core/host/orchProtocol'
import { withoutFolders } from '../../core/files/resultFiles'
import { checksRefusal, pieceOf, type OrchServerDeps } from '../../core/orchestration/command'
import { BundleRefused, makeBundle, reachableOf, takeBundle } from '../../core/orchestration/exec/commitBundle'
import { askedFor, type PlacementEntry } from '../../core/orchestration/remotePlacement'
import { runEndOf } from '../../core/orchestration/running'
import { createJob, createTask, startJobRun, type OrchState } from '../../core/orchestration/state'
import { outputSpan } from '../../core/orchestration/taskOutputs'
import type { Job, JobRun, PlacementEvidence, Task } from '../../core/orchestration/types'
import { defaultGateProbe } from '../../core/sessions/pathProbe'
import { git, isCleanWorktree } from '../../core/worktrees/git'
import { evidenceOf, isOver, newsAfter, openAttempt, placedWork, placementStateOf, stateDigest, type PlacedWork } from './state'
import type { PlacementFiles } from './store'

type Reply = { status: number; body: unknown }
/** One call: who sent it, this Host's own deps for it, and a command of this Host run as the same caller. */
export interface PlacementCall {
  principal: ControllerPrincipal
  deps: OrchServerDeps
  run(cmd: string, args: Record<string, unknown>): Promise<Reply>
}
export interface Placements {
  answer(cmd: string, args: Record<string, unknown>, call: PlacementCall): Promise<Reply>
  /** Once, at the Host's start: the files and the commits held for orders that are over, or that never came whole. */
  sweep(): Promise<void>
}

export const PLACEMENT_COMMANDS: ReadonlySet<string> = new Set([...PLACEMENT_READS, ...PLACEMENT_CONTROLS])

const KEYS_MAX = 256
const PATHS_MAX = 500
const OUTPUT_TAIL_MAX = 8 * 1024
/** An answer stops taking further reports past this many characters: they are answered by the next call. */
const ANSWER_MAX = 256 * 1024
const POLL_MS = 500
/** What this computer is short of changes without a commit, so a wait reads it again this often. */
const HOLD_READ_MS = 2_000
/** How long the pieces of an order nobody started are kept past a start of the Host: its sender may be on its way back. */
export const UNSTARTED_KEPT_MS = 24 * 3_600_000

const ok = (body: unknown): Reply => ({ status: 200, body })
const bad = (error: string): Reply => ({ status: 400, body: { error } })
const refuse = (code: PlacementRefusal, error: string, more: Record<string, unknown> = {}): Reply => ({ status: code === 'PLACEMENT_UNKNOWN' ? 404 : 409, body: { error, code, ...more } })
const saidBy = (r: Reply): string => String((r.body as { error?: unknown } | null)?.error ?? r.status)
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export const placedBaseRef = (key: string): string => `refs/astera/placed/${key}/base`
const hasCommit = async (root: string, commit: string): Promise<boolean> =>
  (await git(['rev-parse', '--verify', '--quiet', `${commit}^{commit}`], { cwd: root, env: { GIT_NO_LAZY_FETCH: '1' } })).ok
/** A folder as it is shown to whoever picks a computer: `~` for the home folder. */
export const shownPath = (p: string, home = os.homedir()): string => {
  const under = path.relative(home, p)
  if (under === '') return '~'
  return under.startsWith('..') || path.isAbsolute(under) ? p : path.join('~', under)
}
const isRepository = async (root: string): Promise<boolean> => (await defaultGateProbe(root)) === 'present' && (await git(['rev-parse', '--git-dir'], { cwd: root })).ok

/** Finished work as it was found when it was first asked for: later answers say the same, though its folder is touched. */
interface Kept {
  finishedAt: string
  evidence: PlacementEvidence
  /** Of the result's bundle, once it was asked for; null when the work has no commit of its own. */
  bundle?: { sha256: string; bytes: number } | null
}
type Whole = PlacedWork & { job: Job; run: JobRun; task: Task }
const isWhole = (w: PlacedWork | null): w is Whole => w?.job !== undefined && w.run !== undefined && w.task !== undefined

export function createPlacements(d: {
  files: PlacementFiles
  state(): OrchState
  runtimeId(): string | undefined
  loggedIn(accountId: string): Promise<boolean>
  /** What this Runtime holds back now and for which Runs (admission.ts). Null when it holds nothing back. */
  holdNow(): Promise<{ hold: Hold | null; held: Record<string, number> } | null>
  log(m: string): void
  now(): string
  pollMs?: number
}): Placements {
  const { files } = d
  // Two calls for one key would each find no Job yet, or join pieces the other just dropped
  const queues = new Map<string, Promise<unknown>>()
  const serial = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const next = (queues.get(key) ?? Promise.resolve()).then(fn, fn)
    const settled = next.catch(() => {}).then(() => {
      if (queues.get(key) === settled) queues.delete(key)
    })
    queues.set(key, settled)
    return next
  }

  const mark = async (deps: OrchServerDeps, key: string, change: Partial<PlacementEntry>): Promise<void> => {
    const s = deps.getState()
    const entries = s.placements ?? []
    const known = entries.some((e) => e.key === key)
    await deps.setState({ ...s, placements: known ? entries.map((e) => (e.key === key ? { ...e, ...change } : e)) : [...entries, { key, at: d.now(), ...change }] })
  }

  /** The commit an order started from is let go, and its files with it. False while its repository does not answer: the files
   *  stay then, since they say which one it is. */
  const letGo = async (key: string): Promise<boolean> => {
    const root = await files.place(key)
    if (root !== null) {
      const there = await defaultGateProbe(root)
      if (there === 'timeout') return false
      if (there === 'present') await git(['update-ref', '-d', placedBaseRef(key)], { cwd: root })
    }
    await files.drop(key)
    return true
  }

  /** Written down so that a Host that starts again says the same; it is known here meanwhile, so a disk that fails costs that
   *  much and not the answer, which carries the other work of the same call too. */
  const saveResult = async (key: string, result: Kept): Promise<void> => {
    await files.saveResult(key, result).catch((e: unknown) => d.log(`placements: the result of ${key} was not written: ${message(e)}`))
  }

  const kept = new Map<string, Kept>()
  /** What came of finished work, found once and kept. Found again when it was opened again there and finished anew. */
  const resultOf = async (key: string, w: Whole): Promise<Kept> => {
    const finishedAt = new Date(runEndOf(d.state(), w.run)).toISOString()
    const had = kept.get(key) ?? ((await files.result(key)) as Kept | null)
    if (had && had.finishedAt === finishedAt) {
      kept.set(key, had)
      return had
    }
    const base = w.job.placed!.base
    const limitations: string[] = []
    let head: string | undefined
    const folder = w.run.worktree
    if (folder !== undefined && (await defaultGateProbe(folder)) === 'present') {
      const at = await git(['rev-parse', 'HEAD'], { cwd: folder })
      if (at.ok) head = at.stdout
      const left = await isCleanWorktree(folder).catch(() => null)
      if (left === null) limitations.push('its folder could not be checked for uncommitted changes')
      else if (!left.clean) limitations.push(`${left.changedCount} changed ${left.changedCount === 1 ? 'file was' : 'files were'} left uncommitted there`)
    }
    head ??= d.state().dispatches.filter((x) => x.taskId === w.task.id && x.git?.head !== undefined).at(-1)?.git?.head
    if (head === undefined) {
      head = base
      limitations.push('its folder is gone, and no commit of it is on record')
    }
    const diff = head === base ? null : await git(['diff', '--name-only', '-z', base, head], { cwd: w.job.cwd })
    if (diff && !diff.ok) limitations.push('the changed files could not be listed')
    const changedPaths = diff?.ok ? diff.stdout.split('\0').filter((p) => p !== '') : []
    if (changedPaths.length > PATHS_MAX) limitations.push(`only ${PATHS_MAX} of ${changedPaths.length} changed files are listed`)
    const evidence = evidenceOf(d.state(), w, { runtimeId: d.runtimeId() ?? '', base, head, changedPaths: changedPaths.slice(0, PATHS_MAX), limitations })
    const found: Kept = {
      finishedAt,
      evidence: { ...evidence, checks: evidence.checks.map((c) => (c.outputTail !== undefined ? { ...c, outputTail: c.outputTail.slice(-OUTPUT_TAIL_MAX) } : c)) }
    }
    kept.set(key, found)
    await saveResult(key, found)
    return found
  }
  const isDone = (s: OrchState, w: PlacedWork | null): w is Whole =>
    isWhole(w) && w.entry.stoppedAt === undefined && w.entry.releasedAt === undefined && w.task.cancelled === undefined && isOver(w.task)

  type Waits = Awaited<ReturnType<typeof d.holdNow>>
  const reportOf = async (s: OrchState, ask: { key: string; after?: string }, waits: Waits, blocked: ReadonlyMap<string, unknown>): Promise<PlacementReport> => {
    const work = placedWork(s, ask.key)
    const result = isDone(s, work) ? await resultOf(ask.key, work) : null
    const state = placementStateOf(s, ask.key, {
      hold: work?.run && (waits?.held[work.run.id] ?? 0) > 0 ? (waits?.hold ?? null) : null,
      blocked: (id) => blocked.has(id),
      evidence: () => result!.evidence
    })
    const sessionId = work?.task && openAttempt(s, work.task)?.sessionId
    const ids = {
      ...(work?.job ? { jobId: work.job.id } : {}),
      ...(work?.run ? { runId: work.run.id } : {}),
      ...(work?.task ? { taskId: work.task.id } : {}),
      ...(sessionId !== undefined && !sessionId.startsWith('pending:') ? { sessionId } : {})
    }
    return { key: ask.key, digest: stateDigest(state, ids), state, ...ids, news: newsAfter(s, ask.key, ask.after) }
  }

  /** `choices`: with what a Task of theirs may name here, the accounts and each project's run configurations. */
  const match = async (args: Record<string, unknown>, deps: OrchServerDeps): Promise<Reply> => {
    const commits = args.commits
    if (!Array.isArray(commits) || commits.length === 0 || commits.length > CANDIDATES_MAX || !commits.every(isObjectId))
      return bad(`placements-match needs 1 to ${CANDIDATES_MAX} full commit ids`)
    const projects = [...d.state().projects].sort((a, b) => a.addedAt.localeCompare(b.addedAt))
    const found: ({ projectId: string; name: string; path: string; commits: string[] } | null)[] = projects.map(() => null)
    let next = 0
    const look = async (): Promise<void> => {
      while (next < projects.length) {
        const at = next++
        const p = projects[at]
        try {
          if (!(await isRepository(p.path))) continue
          const has = await reachableOf(p.path, commits)
          if (has.length > 0) found[at] = { projectId: p.id, name: p.name, path: shownPath(p.path), commits: has }
        } catch (e) {
          d.log(`placements: ${p.path} could not say which commits it has: ${message(e)}`)
        }
      }
    }
    await Promise.all([look(), look(), look(), look()])
    const matched = found.filter((f) => f !== null)
    if (args.choices !== true) return ok({ projects: matched })
    const known = (await deps.listAccounts()).filter((a) => a.provider === 'claude' || a.provider === 'codex')
    const accounts = await Promise.all(known.map(async (a) => ({ id: a.id, label: a.label, provider: a.provider, signedIn: await d.loggedIn(a.id) })))
    const checksOf = async (projectId: string): Promise<unknown[]> =>
      ((await deps.listRunConfigs?.(projects.find((p) => p.id === projectId)!.path)) ?? []).map(({ id, name, type }) => ({ id, name, type }))
    return ok({ accounts, projects: await Promise.all(matched.map(async (m) => ({ ...m, checks: await checksOf(m.projectId) }))) })
  }

  const wait = async (args: Record<string, unknown>, deps: OrchServerDeps): Promise<Reply> => {
    const { keys, timeoutMs = PLACEMENT_WAIT_MAX } = args
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) return bad('timeoutMs must be a number')
    const isAsk = (k: unknown): k is { key: string; seen?: string; after?: string } =>
      isRecord(k) && isPlacementKey(k.key) && (k.seen === undefined || typeof k.seen === 'string') && (k.after === undefined || typeof k.after === 'string')
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > KEYS_MAX || !keys.every(isAsk)) return bad(`placements-wait needs 1 to ${KEYS_MAX} keys`)
    const asked = askedFor(d.state(), keys.map((k) => k.key), d.now())
    // A Host that is leaving writes nothing more, and still answers
    if (asked !== d.state()) await deps.setState(asked).catch((e: unknown) => d.log(`placements: that the work was asked for was not written: ${message(e)}`))
    const end = Date.now() + Math.min(Math.max(timeoutMs, 0), PLACEMENT_WAIT_MAX)
    let waits: Waits = null
    let readAt = -Infinity
    let before = ''
    let seen: OrchState | null = null
    for (;;) {
      if (Date.now() - readAt >= HOLD_READ_MS || d.state() !== seen) {
        waits = await d.holdNow().catch(() => null)
        readAt = Date.now()
      }
      const blocked = deps.blockedSessions?.() ?? new Map<string, unknown>()
      const s = d.state()
      const now = JSON.stringify([waits?.hold?.why, waits?.held, [...blocked.keys()].sort()])
      if (s !== seen || now !== before) {
        seen = s
        before = now
        const changed: PlacementReport[] = []
        let size = 0
        for (const ask of keys) {
          const r = await reportOf(s, ask, waits, blocked)
          if (r.digest === ask.seen && r.news.length === 0) continue
          changed.push(r)
          size += JSON.stringify(r).length
          if (size > ANSWER_MAX) break
        }
        if (changed.length > 0) return ok({ changed, now: d.now() })
      }
      const left = end - Date.now()
      if (left <= 0) return ok({ changed: [], now: d.now() })
      await new Promise((r) => setTimeout(r, Math.min(left, d.pollMs ?? POLL_MS)))
    }
  }

  /** Whether this disk takes that many bytes beside what the person has it keep free. */
  const fits = async (deps: OrchServerDeps, bytes: number): Promise<boolean> => {
    const f = (await deps.gateFigures?.()) ?? null
    return !f?.disk || f.limits.freeDiskGb <= 0 || f.disk.free - bytes >= f.limits.freeDiskGb * GIB
  }

  const upload = async (key: string, args: Record<string, unknown>, deps: OrchServerDeps): Promise<Reply> => {
    const { sha256, index, total, data } = args
    if (!isSha256(sha256) || !isPieceCount(total) || typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= total)
      return bad('placements-upload needs the bundle’s sha256, how many pieces it has and which one this is')
    if (typeof data !== 'string' || data === '' || data.length > Math.ceil(PIECE_BYTES / 3) * 4) return bad(`a piece is 1 to ${PIECE_BYTES} bytes, in base64`)
    const entry = placedWork(d.state(), key)?.entry
    if (entry?.stoppedAt !== undefined) return refuse('PLACEMENT_STOPPED', 'this work was told to stop')
    if (entry) return ok({ started: true, held: [] })
    const held = await files.held(key, sha256)
    if (!(await fits(deps, (total - held.length) * PIECE_BYTES)))
      return refuse('PLACEMENT_DISK', 'the commits do not fit on this computer’s disk beside what it keeps free')
    return ok({ held: await files.put(key, sha256, index, Buffer.from(data, 'base64')) })
  }

  const idsOf = (key: string): Reply => {
    const w = placedWork(d.state(), key)
    return ok({ jobId: w?.entry.jobId, ...(w?.run ? { runId: w.run.id } : {}), ...(w?.task ? { taskId: w.task.id } : {}) })
  }

  /** The base commit, held under the key's ref: from the bundle that arrived, or already here. Null when it is. */
  const holdBase = async (key: string, root: string, order: { base: string; bundle: { sha256: string; pieces: number } | null }): Promise<Reply | null> => {
    const notThere = refuse('PLACEMENT_BASE', `commit ${order.base} is not in this computer’s repository`)
    if (order.bundle === null) {
      if (!(await hasCommit(root, order.base))) return notThere
      await files.savePlace(key, root)
      const set = await git(['update-ref', placedBaseRef(key), order.base], { cwd: root })
      if (!set.ok) throw new Error(`git could not hold ${order.base}: ${set.stderr || set.stdout}`)
      return null
    }
    const { sha256, pieces } = order.bundle
    const file = await files.join(key, sha256, pieces)
    if (file === null) return refuse('PLACEMENT_PIECES', 'pieces of the commits have not arrived', { held: await files.held(key, sha256) })
    try {
      await files.savePlace(key, root)
      await takeBundle({ root, file, sha256, ref: placedBaseRef(key), head: order.base })
      return null
    } catch (e) {
      if (!(e instanceof BundleRefused)) throw e
      if (e.code === 'HEAD_MISMATCH') return notThere
      await files.dropPieces(key)
      return refuse('PLACEMENT_BUNDLE', `the commits that arrived are damaged: ${e.message}`)
    }
  }

  const start = async (key: string, args: Record<string, unknown>, { principal, deps }: PlacementCall): Promise<Reply> => {
    const order = placementOrderOf(args.order)
    if (!order) return bad('placements-start needs a whole order')
    const stopped = refuse('PLACEMENT_STOPPED', 'this work was told to stop')
    const entry = placedWork(d.state(), key)?.entry
    if (entry?.stoppedAt !== undefined) return stopped
    if (entry) return idsOf(key)
    const project = d.state().projects.find((p) => p.id === order.projectId)
    if (!project) return refuse('PLACEMENT_PROJECT', `unknown project: ${order.projectId}`)
    if (!(await isRepository(project.path))) return refuse('PLACEMENT_PROJECT', `project ${project.id}'s folder is no Git repository now`)
    const accounts = await deps.listAccounts()
    const used = order.accountIds.map((id) => accounts.find((a) => a.id === id))
    for (const [i, a] of used.entries()) {
      if (!a) return refuse('PLACEMENT_ACCOUNT', `unknown account: ${order.accountIds[i]}`)
      if (a.provider !== 'claude' && a.provider !== 'codex') return refuse('PLACEMENT_ACCOUNT', `account ${a.id} is not a Claude or Codex account`)
      if (a.provider !== used[0]!.provider) return refuse('PLACEMENT_ACCOUNT', 'the accounts must not mix providers')
      if (!(await d.loggedIn(a.id))) return refuse('PLACEMENT_ACCOUNT', `account ${a.id} is not logged in`)
    }
    if (order.checkIds) {
      const refusals = await Promise.all(order.checkIds.map((id) => checksRefusal(deps, { cwd: project.path, id: project.id }, [id])))
      const missing = order.checkIds.filter((_, i) => refusals[i] !== null)
      if (missing.length > 0) return refuse('PLACEMENT_CHECK', saidBy(refusals.find((r) => r !== null)!), { missing })
    }
    const refused = await holdBase(key, project.path, order)
    if (refused) return refused

    // Nothing is awaited between this read and the commit: the Job, its Task, its Run and the key are there together or not at all
    const s = d.state()
    if (placedWork(s, key)?.entry.stoppedAt !== undefined) {
      await letGo(key)
      return stopped
    }
    const now = d.now()
    const must = <T>(r: { ok: true; state: OrchState; value: T } | { ok: false; error: string }): { state: OrchState; value: T } => {
      if (!r.ok) throw new Error(r.error)
      return r
    }
    const job = must(
      createJob(
        s,
        {
          objective: order.title,
          cwd: project.path,
          projectId: project.id,
          concurrency: 1,
          autoDispatch: true,
          createdBy: { kind: 'controller', clientId: principal.clientId, name: principal.name },
          ...(order.convergence ? { convergence: order.convergence } : {}),
          placed: { key, from: principal.name, base: order.base }
        },
        now
      )
    )
    const task = must(
      createTask(
        job.state,
        {
          jobId: job.value.id,
          title: order.title,
          spec: order.spec,
          deps: [],
          accountIds: order.accountIds,
          ...(order.checkIds ? { validateConfigIds: order.checkIds } : {}),
          ...(order.review ? { reviewRequested: true } : {})
        },
        now
      )
    )
    const run = must(startJobRun(task.state, job.value.id, now))
    await deps.setState({ ...run.state, placements: [...(run.state.placements ?? []), { key, jobId: job.value.id, at: now }] })
    await files.dropPieces(key)
    d.log(`placements: ${principal.name} handed over "${order.title}" as job ${job.value.id}`)
    return idsOf(key)
  }

  const stop = async (key: string, { deps, run }: PlacementCall): Promise<Reply> => {
    if (placedWork(d.state(), key)?.entry.stoppedAt === undefined) await mark(deps, key, { stoppedAt: d.now() })
    await files.dropPieces(key)
    const w = placedWork(d.state(), key)
    // Asked again after an answer that was lost, or after this Host ended between the mark and the stop
    const over = (): boolean => {
      const task = placedWork(d.state(), key)?.task
      return task === undefined || isOver(task)
    }
    if (!w?.run || w.run.paused === true || over()) return ok({ stopped: true })
    const { id } = w.run
    const r = await run('runs-stop', { id })
    if (r.status < 400 || over()) return ok({ stopped: true })
    if ((r.body as { reason?: unknown } | null)?.reason === 'still-starting') return refuse('PLACEMENT_BUSY', saidBy(r))
    // A person there keeps its session open: that stays theirs, and nothing further starts
    const s = d.state()
    await deps.setState({ ...s, runs: s.runs.map((x) => (x.id === id ? { ...x, paused: true } : x)) })
    d.log(`placements: job ${w.job?.id} goes on no further, but its session was left open: ${saidBy(r)}`)
    return ok({ stopped: true, sessionLeft: true })
  }

  const fetch = async (key: string, args: Record<string, unknown>, deps: OrchServerDeps): Promise<Reply> => {
    const { index } = args
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) return bad('placements-fetch needs which piece')
    const s = d.state()
    const w = placedWork(s, key)
    if (w?.entry.stoppedAt !== undefined) return refuse('PLACEMENT_STOPPED', 'this work was told to stop')
    if (!isWhole(w) || w.entry.releasedAt !== undefined) return refuse('PLACEMENT_UNKNOWN', 'there is no such work here')
    if (!isDone(s, w)) return refuse('PLACEMENT_RUNNING', 'this work is not finished')
    const result = await resultOf(key, w)
    const { base, head } = result.evidence
    if (result.bundle === undefined) {
      try {
        const bundle = head === base ? null : await makeBundle({ root: w.job.cwd, commit: head, known: [base], file: await files.bundleFile(key), fits: (bytes) => fits(deps, bytes) })
        result.bundle = bundle
        await saveResult(key, result)
      } catch (e) {
        if (e instanceof BundleRefused && e.code === 'BUNDLE_TOO_BIG') return refuse('PLACEMENT_TOO_BIG', e.message)
        if (e instanceof BundleRefused && e.code === 'NO_ROOM') return refuse('PLACEMENT_DISK', e.message)
        throw e
      }
    }
    if (result.bundle === null) return ok({ total: 0 })
    const { sha256, bytes } = result.bundle
    const total = Math.ceil(bytes / PIECE_BYTES)
    if (index >= total) return bad(`the result has ${total} pieces`)
    const data = await files.piece(key, index, PIECE_BYTES)
    if (data === null) {
      // Its file was deleted by hand: packed again when it is asked again
      delete result.bundle
      throw new Error('the result’s commits are not on this disk any more')
    }
    return ok({ total, sha256, bytes, index, data: data.toString('base64') })
  }

  const release = async (key: string, { deps }: PlacementCall): Promise<Reply> => {
    const s = d.state()
    const w = placedWork(s, key)
    if (!w) return refuse('PLACEMENT_UNKNOWN', 'there is no such work here')
    let stays: string | undefined
    if (w.entry.releasedAt === undefined) {
      if (w.task && w.entry.stoppedAt === undefined && !isOver(w.task)) return refuse('PLACEMENT_RUNNING', 'this work is not finished')
      const folder = w.run?.worktree
      if (folder !== undefined && deps.removeWorktrees) {
        const r = await deps.removeWorktrees([folder])
        // Uncommitted changes are left to the person here. What holds the folder, or kept git from looking, passes
        if (r.dirty?.includes(folder)) stays = 'dirty'
        else if (r.unchecked?.includes(folder) || r.failed.includes(folder)) return refuse('PLACEMENT_BUSY', 'its folder could not be removed yet')
      }
      await mark(deps, key, { releasedAt: d.now() })
    }
    kept.delete(key)
    await letGo(key)
    return ok({ released: true, ...(stays !== undefined ? { kept: stays } : {}) })
  }

  const answerQuestion = async (key: string, args: Record<string, unknown>, { run }: PlacementCall): Promise<Reply> => {
    const { questionId, answer } = args
    if (typeof questionId !== 'string' || typeof answer !== 'string' || answer === '') return bad('placements-answer needs the question’s id and an answer')
    const s = d.state()
    const runId = placedWork(s, key)?.run?.id
    const gate = s.gates.find((g) => g.id === questionId && g.runId === runId)
    const asked = s.messages.find((m) => m.id === questionId && m.runId === runId && m.type === 'question')
    if (runId === undefined || (!gate && !asked)) return refuse('PLACEMENT_UNKNOWN', 'this work asks no such question')
    const given = gate ? gate.resolution : asked!.answerBody
    if (gate ? gate.status === 'open' : (given ?? '') === '')
      return gate ? await run('gate-resolve', { id: questionId, resolution: answer }) : await run('reply', { id: questionId, body: answer })
    return given === answer ? ok({ answered: true }) : refuse('PLACEMENT_ANSWERED', 'the question was answered another way', { answer: given })
  }

  /** The videos and images the work made, or a piece of one: from its folder, and from what was kept once that is let go. */
  const media = async (cmd: string, key: string, args: Record<string, unknown>, { resultFiles }: OrchServerDeps): Promise<Reply> => {
    const s = d.state()
    const task = placedWork(s, key)?.task
    if (!task) return refuse('PLACEMENT_UNKNOWN', 'there is no such work here')
    if (!resultFiles) return { status: 501, body: { error: 'this Host reads no files of its work' } }
    const span = outputSpan(task, s.dispatches, 'all')
    const refused = ({ status, message: error, code }: { status: number; message: string; code: string }): Reply => ({ status, body: { error, code } })
    if (cmd === 'placements-media') {
      const r = span ? await resultFiles.list(span) : { total: 0, cut: false, files: [] }
      return 'refused' in r ? refused(r.refused) : ok(withoutFolders(r))
    }
    if (typeof args.file !== 'string' || args.file === '') return bad(`${cmd} needs the file’s name`)
    const piece = pieceOf(args)
    if ('status' in piece) return piece
    if (!span) return refused({ status: 404, code: 'FILE_NOT_FOUND', message: 'this work has not begun' })
    const r = await resultFiles.chunk(span, args.file, piece)
    return 'refused' in r ? refused(r.refused) : ok(r)
  }

  return {
    answer: async (cmd, args, call) => {
      if (cmd === 'placements-match') return await match(args, call.deps)
      if (cmd === 'placements-wait') return await wait(args, call.deps)
      const { key } = args
      if (!isPlacementKey(key)) return bad(`${cmd} needs the work’s key`)
      if (cmd === 'placements-media' || cmd === 'placements-media-chunk') return await media(cmd, key, args, call.deps)
      return await serial(key, async () => {
        switch (cmd) {
          case 'placements-upload':
            return await upload(key, args, call.deps)
          case 'placements-start':
            return await start(key, args, call)
          case 'placements-stop':
            return await stop(key, call)
          case 'placements-fetch':
            return await fetch(key, args, call.deps)
          case 'placements-release':
            return await release(key, call)
          case 'placements-answer':
            return await answerQuestion(key, args, call)
          default:
            return bad(`unknown command: ${cmd}`)
        }
      })
    },

    sweep: async () => {
      for (const key of await files.keys())
        await serial(key, async () => {
          const entry = placedWork(d.state(), key)?.entry
          if (entry && entry.stoppedAt === undefined && entry.releasedAt === undefined) await files.dropPieces(key)
          else if (entry || Date.now() - (await files.touchedAt(key)) > UNSTARTED_KEPT_MS) await letGo(key)
        }).catch((e: unknown) => d.log(`placements: ${key} could not be cleared away: ${message(e)}`))
    }
  }
}
