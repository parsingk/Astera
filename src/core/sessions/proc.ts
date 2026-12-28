// A line process as the app holds it — PtyLike without rows and columns (chat-sessions design §6.1).
// Two implementations: main/host/procFactory.ts over the Host, main/chat/nodeProcFactory.ts over
// child_process when there is no Host. Callers store a ProcLike and never care which they got.
import type { PtyMeta } from '../host/protocol'

export interface ProcLike {
  /** 0 until the Host has answered the spawn (procFactory.ts); the real pid on the fallback. */
  pid: number
  /** One complete stdout line, newline removed. One listener: a second call takes the first one's
   *  place. A handle may return an unsubscribe (the Host's, hostProcs.ts); the app's return nothing. */
  onLine(cb: (line: string) => void): void | (() => void)
  /** The exit, and the process's last words on stderr when anyone collected them. `stderrTail` is
   *  absent when nothing was collected — an older Host does not send it (design S4) — and that is
   *  different from a process that simply printed nothing. `endNotSeen` marks an end reported for an error after the
   *  process started (a kill that could not be delivered, nodeProcFactory): it is treated as over, but it may still be
   *  running, so nothing reads it as an observed end (universal agents Task 14, acp/client.ts watchExit). */
  onExit(cb: (e: { exitCode: number; stderrTail?: string; endNotSeen?: true }) => void): void | (() => void)
  /** One line to stdin; the newline is added. `by.person`: the turn a person sent, which only a process behind the Host
   *  reads (it tells a person's prompt by it, observe deferred fix round 2); never a handshake or control line. */
  write(line: string, by?: { person: true }): void
  kill(): void
  /** Called once for each stdout line dropped for passing `maxLineChars`, with the characters held when the limit was
   *  passed. Only nodeProcFactory implements it; a Host-backed handle has no such report. */
  onOversize?(cb: (chars: number) => void): void
  /** Merges keys into the note this process was spawned with. Absent on the fallback for the reason
   *  PtyLike.remember is: only a Host-owned process has anywhere to keep a note. */
  remember?(patch: Record<string, unknown>): void
  /** Whether a write from this handle reaches the process now. Only the Host's handle has it
   *  (host/hostProcs.ts): it is false while an app socket holds the proc (chat takeover, the one-writer
   *  rule), and a write then throws. Absent means always. */
  mayWrite?(): boolean
  /** Closes the process's stdin, its way to end by itself for an agent whose tree holds what outlives it (acp/connection.ts
   *  closeGraceMs). Only nodeProcFactory implements it; without it a close kills the tree, as before. */
  endInput?(): void
  /** Whether the process keeps running after the app quits — stamped by createProcRouter, exactly as
   *  createPtyRouter stamps PtyLike. */
  outlivesApp?: boolean
}

export interface ProcSpawnOptions {
  cwd: string
  env: Record<string, string | undefined>
  /** What the app needs to rebuild its record after a restart. Only the Host-backed factory uses it. */
  meta?: PtyMeta
  /** An ACP agent (batch C 9): on macOS and Linux the process leads its own process group and a kill ends the whole
   *  group, so what the agent started goes too. Windows already ends the tree. Only nodeProcFactory reads it. */
  group?: boolean
  /** A stdout line longer than this is dropped and reported by onOversize; unset means no limit. Only nodeProcFactory reads it. */
  maxLineChars?: number
}

export type ProcFactory = (file: string, args: string[], opts: ProcSpawnOptions) => ProcLike
