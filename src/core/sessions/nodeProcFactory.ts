// A line process as the app's own child — the ProcFactory used when there is no Host (dev mode, or a
// Host that is down). It dies with the app, and the session built on it says so (chat-sessions design
// §6.5). Lines are split by the same splitter the Host uses.
import { spawn } from 'node:child_process'
import { createLineSplitter } from '../host/lines'
import { treeKillCommand } from '../run/kill'
import type { ProcFactory, ProcLike } from './proc'
import { createStderrTail } from './stderrTail'

/** How long a process group has after SIGTERM before SIGKILL (batch C 9). */
export const GROUP_KILL_GRACE_MS = 3_000

/** Signals the process group `pid` leads; false when no process of it is left. */
const signalGroup = (pid: number, signal: NodeJS.Signals | 0): boolean => {
  try {
    process.kill(-pid, signal)
    return true
  } catch {
    return false
  }
}

export const nodeProcFactory: ProcFactory = (file, args, opts): ProcLike => {
  // Its own group on macOS and Linux (detached makes it the leader of a new one), so the whole group can be ended
  const group = opts.group === true && process.platform !== 'win32'
  const child = spawn(file, args, { cwd: opts.cwd, env: opts.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: group })
  let groupKilled = false
  let onLine: (line: string) => void = () => {}
  let onExit: (e: { exitCode: number; stderrTail?: string; endNotSeen?: true }) => void = () => {}
  let ended = false
  let exitTimer: NodeJS.Timeout | null = null
  /** Whether the child started: an `error` before it is a spawn that failed, where nothing ran */
  let spawned = false
  let onOversize: (chars: number) => void = () => {}
  const splitter = createLineSplitter((line) => onLine(line), {
    ...(opts.maxLineChars !== undefined ? { maxChars: opts.maxLineChars } : {}),
    onOversize: (chars) => onOversize(chars)
  })
  const tail = createStderrTail()
  const end = (code: number, notSeen = false): void => {
    if (ended) return
    ended = true
    if (exitTimer) {
      clearTimeout(exitTimer)
      exitTimer = null
    }
    splitter.flush()
    onExit({ exitCode: code, ...(tail.value() !== undefined ? { stderrTail: tail.value() } : {}), ...(notSeen ? { endNotSeen: true as const } : {}) })
  }
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (c: string) => splitter.push(c))
  child.stderr?.setEncoding('utf8')
  // Still drained — a child blocked on stderr was the original reason this line existed — but the last
  // 4000 characters are kept now. When the CLI dies at birth this is the only account of why, and the
  // chat pane had none (design D1).
  child.stderr?.on('data', (c: string) => tail.push(c))
  // Node only guarantees stdio has been fully delivered at 'close', not 'exit' — this tail exists to
  // catch a process's *last* write, so a write racing 'exit' is the case it is for, not a corner case.
  // 'close' is the real trigger; 'exit' only arms a short grace timer that reports the same end if
  // 'close' still has not arrived — a grandchild holding a pipe open would otherwise mean 'close'
  // never fires at all, and this session would never be reported as ended.
  child.on('close', (code, signal) => end(code ?? (signal ? 1 : 0)))
  child.on('exit', (code, signal) => {
    // 'close' 가 먼저 왔거나 'error' 가 이미 끝냈으면 걸 것이 없다. end() 가 idempotent 라 해는
    // 없지만, 아무도 지우지 않는 타이머가 150ms 동안 이벤트 루프를 붙들어 테스트에서 열린 핸들로 보인다.
    if (ended) return
    exitTimer = setTimeout(() => end(code ?? (signal ? 1 : 0)), 150)
  })
  child.on('spawn', () => {
    spawned = true
  })
  // Node emits `error` for a spawn that failed and for a kill it could not deliver. The second still ends the handle, as
  // before, but the child may be running: the end is marked as not seen (universal agents Task 14, fix round 1)
  child.on('error', () => end(1, spawned))
  // A stream failing under a write or read is the child going away; `exit`/`error` on the child
  // already report that — these must not throw.
  child.stdin?.on('error', () => {})
  child.stdout?.on('error', () => {})
  child.stderr?.on('error', () => {})
  return {
    get pid() {
      return child.pid ?? 0
    },
    onLine: (cb) => {
      onLine = cb
    },
    onExit: (cb) => {
      onExit = cb
    },
    onOversize: (cb) => {
      onOversize = cb
    },
    write: (line) => {
      if (!ended) child.stdin?.write(`${line}\n`)
    },
    endInput: () => {
      if (!ended) child.stdin?.end()
    },
    kill: () => {
      if (group) {
        // Even after the leader ended: what it started may still be in the group. SIGTERM, then SIGKILL to whatever of
        // the group is left after the grace
        const pid = child.pid
        if (!pid || groupKilled) return
        groupKilled = true
        signalGroup(pid, 'SIGTERM')
        setTimeout(() => {
          if (signalGroup(pid, 0)) signalGroup(pid, 'SIGKILL')
        }, GROUP_KILL_GRACE_MS).unref()
        return
      }
      if (ended || !child.pid) return
      // treeKillCommand(platform, pid) — pid then platform, as the brief first had it, is not this
      // function's real parameter order (src/core/run/kill.ts). It does still return null on posix,
      // where the caller falls back to SIGTERM to the child itself — not its children; treeKillCommand's
      // posix contract is the same, and codex app-server's own children are its to clean up on SIGTERM.
      const k = treeKillCommand(process.platform, child.pid)
      if (k === null) child.kill('SIGTERM')
      else spawn(k.file, k.args, { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
    }
  }
}
