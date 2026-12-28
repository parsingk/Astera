// UA-49 (universal agent platform spec §12, 동시 세션 및 장시간 부하; §12.1 Process cleanup): many agent sessions at once
// for a long time, with fake ACP agents only (soakAgent.mjs), and then no process left, no session's turns in another's
// journal or out of order, and no memory growth beyond what the manager keeps by design.
//
// Not part of `npm test` (vitest.config.ts leaves *.soak.test.ts out): `npm run test:soak` runs it through
// vitest.soak.config.ts, which gives the worker --expose-gc. SOAK_MINUTES (default 1) and SOAK_SESSIONS (default 8) set
// its length and its width, SOAK_SEED replays a run (each run prints its own); the soak workflow (soak.yml) runs it on
// demand on the three systems.
//
// It runs in rounds. In a round each of the SESSIONS slots opens a session on the Host's manager and runs 8 to 24 turns
// on it, all slots at once: most turns stream a reply and end, some are cancelled and answer the cancel; the last turn
// sometimes crashes the agent or ignores its cancel (the manager then ends the agent's tree), and the session is closed.
// Every agent starts a child of its own, as a tool would. Rounds go on until SOAK_MINUTES is over, two at the least: the
// first is the warm-up. At the end:
//
// - **Processes:** every agent started is gone, and so is every child an agent started (spec 12.1: no orphan agent
//   process), and the process and pipe handles this process holds are back to what they were before the first session.
// - **Order and isolation:** each session's journal holds exactly the prompts its slot sent, in the order sent, each turn
//   finished once and as its kind ends, and only its own replies, by the tag and turn number the agent says back.
// - **Memory:** the heap after a full collection grows from the end of the warm-up to the end by no more than MEMORY
//   allows: the manager keeps every session it held, a closed one too, with its record and its conversation in memory as
//   its journal holds it (acpSessions.ts, Journal: CONVERSATION_MEMORY_MAX per session), so the heap may grow with what
//   the journals and the registry grew, up to twice over for the objects that hold it, and a fixed margin besides. A
//   buffer, listener, timer or connection kept for every turn or every process ever started grows it beyond that.
//
// The turns a second of the first and the last quarter of the rounds after the warm-up are printed too: a manager that
// slows down as the sessions it holds pile up shows there before any wait runs out. A quarter, not a round: a round's
// pace swings with how many cancels that go unanswered (five seconds each) fall in it.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAcpSessionManager, type AcpSessionManager } from './acpSessions'
import type { LaunchGate } from '../core/agents/launchGate'
import type { ExternalReviewer } from '../core/settings/externalReviewers'
import { nodeProcFactory } from '../core/sessions/nodeProcFactory'
import type { ProcFactory } from '../core/sessions/proc'
import { profilePaths } from '../core/profile/paths'

const SOAK = path.join(path.dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'soakAgent.mjs')
const MINUTES = Number(process.env.SOAK_MINUTES ?? '1')
const SESSIONS = Number(process.env.SOAK_SESSIONS ?? '8')
const SEED = Number(process.env.SOAK_SEED ?? Math.floor(Math.random() * 2 ** 31))
/** What the heap may grow by: so many times what the journals and the registry grew (the manager's in-memory copy of
 *  them measured 1.1 times their size: Windows, Node 24, 1 min, 4 sessions, 2026-12-20), and a margin for the
 *  collector's own state, the compiled code of paths first taken late and the strings the runtime interns. */
const MEMORY = { perStoredByte: 2, marginBytes: 48 * 1024 * 1024 }

const OPEN_GATE: LaunchGate = { check: async () => ({ ok: true, env: {}, secretNames: [] }) }

/** A small seeded generator (mulberry32), so a run's choices can be replayed from its seed. */
function random(seed: number): (below: number) => number {
  let a = seed >>> 0
  return (below) => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below)
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Of `pids`, those still running a process of this soak: alive, and its command line names the soak's folder (`trees`,
 *  which every agent and every child of one is handed). A PID that ended goes to another process soon, on Windows above
 *  all, and a long run starts thousands: a 20 minute run on Windows found one of its PIDs answering at the end. When the
 *  command lines cannot be read, every live one counts. */
function stillOurs(pids: number[]): number[] {
  const live = pids.filter(alive)
  if (live.length === 0) return []
  try {
    const text =
      process.platform === 'win32'
        ? execFileSync(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter '${live.map((p) => `ProcessId=${p}`).join(' OR ')}' | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CommandLine }`],
            { encoding: 'utf8', windowsHide: true }
          )
        : execFileSync('ps', ['-o', 'pid=', '-o', 'command=', '-p', live.join(',')], { encoding: 'utf8' })
    return text
      .split(/\r?\n/)
      .map((l) => /^(\d+) (.*)$/.exec(l.trim()))
      .filter((m): m is RegExpExecArray => m !== null && m[2].includes(trees))
      .map((m) => Number(m[1]))
  } catch (e) {
    // ps answers 1 when none of them runs any more
    if (process.platform !== 'win32' && (e as { status?: number }).status === 1) return []
    return live
  }
}

/** The handles of these kinds this process holds: a child process, and the pipes to one. */
const handles = (): Record<string, number> => {
  const out: Record<string, number> = { ProcessWrap: 0, PipeWrap: 0 }
  for (const r of process.getActiveResourcesInfo()) if (r in out) out[r]++
  return out
}

/** The heap after full collections, twice over so what the first one freed the finalizers of is gone too. */
function heap(): number {
  const gc = (globalThis as { gc?: () => void }).gc
  if (typeof gc !== 'function') throw new Error('the soak reads the heap after a full collection: run it with `npm run test:soak` (vitest.soak.config.ts gives --expose-gc)')
  gc()
  gc()
  return process.memoryUsage().heapUsed
}

const filesUnder = (dir: string): string[] =>
  fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(path.join(dir, e.name)) : [path.join(dir, e.name)])) : []
const bytesUnder = (dir: string): number => filesUnder(dir).reduce((n, f) => n + fs.statSync(f).size, 0)

type Kind = 'turn' | 'slow' | 'stubborn' | 'crash'
/** How the journal says a turn of each kind ended: a crash and an unanswered cancel end the turn with what the manager saw. */
const STOP: Record<Kind, (stop: string) => boolean> = {
  turn: (s) => s === 'end_turn',
  slow: (s) => s === 'cancelled',
  stubborn: (s) => s !== 'end_turn' && s !== 'cancelled',
  crash: (s) => s !== 'end_turn' && s !== 'cancelled'
}

let root = ''
let profile = ''
let cwd = ''
let trees = ''
const managers: AcpSessionManager[] = []
const pids: number[] = []

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-soak-'))
  profile = path.join(root, 'profile')
  cwd = path.join(root, 'work')
  trees = path.join(root, 'trees')
  for (const d of [profile, cwd, trees]) fs.mkdirSync(d, { recursive: true })
})
afterAll(async () => {
  for (const m of managers.splice(0)) await m.dispose()
  // A failed run can leave its agents behind: only the processes this soak started, and still its own, are ended
  for (const pid of stillOurs([...pids, ...childPids()])) process.kill(pid)
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // an agent still closing holds its folder a moment longer; the suite's sweep takes it later (vitest.globalSetup.ts)
  }
})

/** The children the agents started, from the files they left. */
function childPids(): number[] {
  return trees === '' || !fs.existsSync(trees) ? [] : fs.readdirSync(trees).map((f) => Number(f.split('.')[1]))
}

describe('UA-49: concurrent sessions under a long load', () => {
  it(`runs ${SESSIONS} sessions at once for ${MINUTES} min and leaves no process, no crossed turn and no growth behind`, async () => {
    const rnd = random(SEED)
    console.log(`soak: ${SESSIONS} sessions, ${MINUTES} min, SOAK_SEED=${SEED}`)
    const reg: ExternalReviewer = { id: 'ext_50a50001', name: 'Soak', command: process.execPath, args: [SOAK, trees] }
    const logs: string[] = []
    const spawn: ProcFactory = (file, args, opts) => {
      const proc = nodeProcFactory(file, args, opts)
      pids.push(proc.pid)
      return proc
    }
    const m = createAcpSessionManager({
      profileDir: profile,
      clientVersion: '9.9.9',
      platform: process.platform,
      agents: async () => [reg],
      spawn,
      env: () => process.env,
      permissionMode: async () => 'yolo',
      policyMode: async () => 'compatibility',
      appAttached: () => false,
      onAppChange: () => () => {},
      // The last lines only, for a failure's message: a long run logs a great deal
      log: (l) => void (logs.push(l) > 400 && logs.splice(0, 200)),
      launch: OPEN_GATE,
      checkVersion: async () => null
    })
    managers.push(m)
    await m.start()
    const before = handles()
    const lifecycle = (id: string): string | undefined => m.record(id)?.lifecycle
    const until = (f: () => void, timeout = 60_000): Promise<void> => vi.waitFor(f, { timeout, interval: 20 })

    /** Every session the soak opened, with what its slot sent it. */
    const lives: { id: string; tag: string; sent: { text: string; kind: Kind }[] }[] = []
    /** One session's life on slot `n`: opened, 8 to 24 turns, closed. */
    async function life(n: number, round: number): Promise<void> {
      const tag = `n${n}r${round}`
      const { id } = await m.create({ agentId: reg.id, cwd }, { callerBoxed: false })
      const sent: { text: string; kind: Kind }[] = []
      lives.push({ id, tag, sent })
      await until(() => expect(lifecycle(id)).toBe('ready'))
      const turns = 8 + rnd(17)
      for (let k = 1; k <= turns; k++) {
        const p = rnd(100)
        const kind: Kind = k < turns ? (p < 85 ? 'turn' : 'slow') : p < 15 ? 'stubborn' : p < 30 ? 'crash' : 'turn'
        const text = `${kind} ${tag} ${k}`
        sent.push({ text, kind })
        await m.send(id, text)
        if (kind === 'turn') await until(() => expect(lifecycle(id)).toBe('ready'))
        else if (kind === 'slow') {
          expect((await m.cancel(id)).outcome, `${id} ${text}`).toBe('confirmed')
          expect(lifecycle(id)).toBe('ready')
        } else if (kind === 'stubborn') {
          // Not seen to stop: the manager ends the agent's tree and leaves the session unknown (spec 12.1)
          expect((await m.cancel(id)).outcome, `${id} ${text}`).toBe('unconfirmed')
          expect(lifecycle(id)).toBe('unknown')
        } else await until(() => expect(lifecycle(id)).toBe('disconnected'))
      }
      await m.stop(id)
      expect(lifecycle(id)).toBe('closed')
    }

    const stored = (): number => bytesUnder(profilePaths(profile).acpSessions)
    const turnsSent = (): number => lives.reduce((n, l) => n + l.sent.length, 0)
    const deadline = Date.now() + MINUTES * 60_000
    let warm: { heap: number; stored: number } | null = null
    /** Each round's turns and how long it took. */
    const rounds: { turns: number; ms: number }[] = []
    for (let round = 0; round < 2 || Date.now() < deadline; round++) {
      const from = { at: performance.now(), turns: turnsSent() }
      await Promise.all(Array.from({ length: SESSIONS }, (_, n) => life(n, round)))
      rounds.push({ turns: turnsSent() - from.turns, ms: performance.now() - from.at })
      // Between rounds no session runs: the heap holds what the manager keeps and nothing in flight
      if (round === 0) warm = { heap: heap(), stored: stored() }
    }
    const end = { heap: heap(), stored: stored() }
    const grown = end.heap - warm!.heap
    const allowed = MEMORY.perStoredByte * (end.stored - warm!.stored) + MEMORY.marginBytes
    const mb = (n: number): string => `${(n / 1024 / 1024).toFixed(1)} MB`
    const count = (kind: Kind): number => lives.reduce((n, l) => n + l.sent.filter((x) => x.kind === kind).length, 0)
    const quarter = Math.max(1, Math.floor((rounds.length - 1) / 4))
    const pace = (some: typeof rounds): string => ((some.reduce((n, r) => n + r.turns, 0) * 1000) / some.reduce((n, r) => n + r.ms, 0)).toFixed(1)
    // Printed before anything is checked, so a failing run says what it ran too
    console.log(
      `soak: ${rounds.length} rounds, ${lives.length} sessions, ${pids.length} agents; turns ${count('turn')} answered, ${count('slow')} cancelled, ` +
        `${count('stubborn')} ignoring the cancel, ${count('crash')} crashing; ${pace(rounds.slice(1, 1 + quarter))} turns/s in the first quarter after the warm-up, ` +
        `${pace(rounds.slice(-quarter))} in the last; ` +
        `heap ${mb(warm!.heap)} after the warm-up, ${mb(end.heap)} at the end (grew ${mb(grown)}, allowed ${mb(allowed)}); journals and registry grew ${mb(end.stored - warm!.stored)}`
    )
    await m.dispose()

    // ---- Processes: every agent and every child of one is gone, and their handles with them
    const children = childPids()
    expect(children).toHaveLength(pids.length)
    await until(() => expect(stillOurs([...pids, ...children])).toEqual([]), 30_000)
    await until(() => expect(handles()).toEqual(before), 30_000)

    // ---- Order and isolation: each journal holds its own slot's prompts, in order, and only its own replies
    for (const { id, tag, sent } of lives) {
      const dir = path.join(profilePaths(profile).acpSessions, id)
      const lines = ['events.1.jsonl', 'events.jsonl']
        .map((f) => path.join(dir, f))
        .filter((f) => fs.existsSync(f))
        .flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim() !== ''))
        .map((l) => JSON.parse(l) as { kind: string; turnId?: string; payload: { role?: string; text?: string; stopReason?: string } })
      const turns: { user: string; agent: string; stops: string[] }[] = []
      const byId = new Map<string, (typeof turns)[number]>()
      for (const e of lines) {
        if (e.kind === 'turn.started' && e.turnId !== undefined) {
          const t = { user: '', agent: '', stops: [] }
          turns.push(t)
          byId.set(e.turnId, t)
        }
        const t = e.turnId !== undefined ? byId.get(e.turnId) : undefined
        if (t === undefined) continue
        if (e.kind === 'message.delta') t[e.payload.role === 'user' ? 'user' : 'agent'] += e.payload.text ?? ''
        if (e.kind === 'turn.finished') t.stops.push(String(e.payload.stopReason))
      }
      expect(turns.map((t) => t.user), id).toEqual(sent.map((s) => s.text))
      sent.forEach(({ kind }, i) => {
        const t = turns[i]
        expect(t.stops.length === 1 && STOP[kind](t.stops[0]), `${id} turn ${i + 1} (${kind}) ended ${JSON.stringify(t.stops)}`).toBe(true)
        const said = [...t.agent.matchAll(/reply (\S+) (\d+) part (\d)/g)].map((x) => `${x[1]} ${x[2]} ${x[3]}`)
        const own = kind === 'turn' ? [1, 2, 3].map((part) => `${tag} ${i + 1} ${part}`) : [`${tag} ${i + 1} 1`]
        // A cancelled, crashed or stubborn turn may end before its one chunk is read: never another session's or turn's
        if (kind === 'turn') expect(said, `${id} turn ${i + 1}`).toEqual(own)
        else expect(said.every((x) => x === own[0]), `${id} turn ${i + 1}: ${said.join(', ')}`).toBe(true)
      })
    }

    // ---- Memory: no growth beyond what the manager keeps by design
    expect(grown, `the heap grew ${mb(grown)}, more than the ${mb(allowed)} the stored sessions account for; last log lines:\n${logs.slice(-20).join('\n')}`).toBeLessThanOrEqual(allowed)
  }, MINUTES * 60_000 + 10 * 60_000)
})
