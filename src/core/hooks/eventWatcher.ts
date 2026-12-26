// Hook event file watcher. Reads the hook payloads astera-hook-capture.cjs appended to
// hook-events/<sessionId>.jsonl, starting from each file's own offset, and hands them to the callback (SlackNotifier.onHookEvent).
// Watcher errors and parse failures are only logged — a failed Slack notification must not block the session.
import { watch, readdirSync, statSync, type FSWatcher } from 'node:fs'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { dirIdentity, dirIdentityAsync, namesAPath } from '../files/watchedDir'
import { AUDIT_HOOK_EVENTS } from './sessionState'
import { firstWords, foreignLine } from '../log/foreign'

/**
 * How often the reconciliation sweep runs. See `sweep` for why there is one at all.
 *
 * Ten seconds is picked against what the sweep is for: the delivery it rescues is "this session has
 * finished" — a Slack message and an idle badge. Ten seconds late reads as a message that arrived a
 * moment later; a minute late reads as a session that hung. Going the other way costs more than it
 * buys: the normal path is `fs.watch`, which is immediate, so a shorter period only adds `readdir`
 * calls to an app that sits open all day.
 */
export const HOOK_SWEEP_MS = 10_000

export class HookEventWatcher {
  private watcher: FSWatcher | null = null
  /** Until start(), and after stop(): the sweep arms no watch. */
  private stopped = true
  /** The file id of the folder the last watch was armed on, kept after that watch is closed: a watch
   *  armed again on the same folder (a moment's failed access, say) keeps the offsets, and one armed on
   *  a new folder starts its files from 0. */
  private armedId: bigint | null = null
  private sweeper: NodeJS.Timeout | null = null
  private offsets = new Map<string, number>() // filePath → byte offset already processed (stable because the file is append-only)
  private draining = new Set<string>() // Per-file re-entrancy guard
  private pending = new Set<string>() // Marks a new event that arrived mid-drain → drain again once this one finishes
  private sweepFailing = false // The last sweep could not read the folder: said once, until a sweep reads it again

  constructor(
    private dir: string,
    private cb: (sessionId: string, payload: unknown) => void,
    private log: (message: string) => void,
    /** Injectable so a test can use a period it can wait out. */
    private sweepMs: number = HOOK_SWEEP_MS,
    /** Start every file already in `dir` at its current end, so events written before this watcher
     *  existed are not delivered (the Host, S6 R13). Files that appear later are read from 0.
     *  `audit`: read the observed sessions' audit files (`<session>.audit.jsonl`) and nothing else, for
     *  the Host's recorder (host/audit/sources.ts); without it those files are passed by, so no other
     *  reader of the folder ever sees an observe-only line. */
    private opts: { startAtEnd?: boolean; watch?: typeof watch; audit?: boolean } = {}
  ) {}

  /** Whether a file of the folder is one this watcher reads. */
  private reads(name: string): boolean {
    return this.opts.audit === true ? name.endsWith(AUDIT_HOOK_EVENTS) : name.endsWith('.jsonl') && !name.endsWith(AUDIT_HOOK_EVENTS)
  }

  /** Arms the folder's watch, when it is not running and the folder is there. Never throws. `known`: the folder's id
   *  as the caller just read it (the sweep, asynchronously); read here, synchronously, when left out. */
  private arm(known?: bigint | null): void {
    if (this.watcher) return
    // Read before the watch opens: a folder replaced in between leaves this id older than the folder
    // watched, which the next check reads as replaced and arms again, rather than an id that passes.
    const id = known === undefined ? dirIdentity(this.dir) : known
    if (id === null) return
    if (this.armedId !== null && id !== this.armedId) this.offsets.clear() // a new folder: its files start from 0
    this.armedId = id
    try {
      const w = (this.opts.watch ?? watch)(this.dir, (_ev, filename) => {
        const name = filename?.toString()
        if (name && name.endsWith('.jsonl')) {
          if (this.reads(name)) void this.drain(path.join(this.dir, name))
          return
        }
        // **The watched folder itself was removed** (watchedDir.ts has the win32 measurement): the watch
        // then fires events named after the folder's own path without a pause, until it is closed. So
        // an event named by a path asks whether the folder is still the one armed on; when it is not,
        // the watch closes, and is armed again now if a new folder is already there, else by the sweep.
        if (name && namesAPath(name) && this.watcher === w) this.recheck()
      })
      w.on('error', (err) => {
        this.log(`hook watcher error: ${err.message}`)
        if (this.watcher === w) this.drop()
      })
      this.watcher = w
    } catch (err) {
      this.log(`hook watcher start failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** Closes the watch when its folder is no longer the one it was armed on, then arms again. `known` as in `arm`. */
  private recheck(known?: bigint | null): void {
    if (!this.watcher) return
    const id = known === undefined ? dirIdentity(this.dir) : known
    if (id === this.armedId) return
    this.log(`hook watcher: ${this.dir} was removed or replaced; the watch is closed until the folder is back`)
    this.drop()
    if (!this.stopped) this.arm(known)
  }

  private drop(): void {
    try {
      this.watcher?.close()
    } catch {
      /* closing a watch that already failed changes nothing */
    }
    this.watcher = null
  }

  start(): void {
    if (this.opts.startAtEnd) {
      // S6 R13: the Host starts long after these files were written; their old idle Notifications are
      // not new stalls. Measured once, here, like JsonlTail's startAtEnd.
      try {
        for (const f of readdirSync(this.dir))
          if (this.reads(f)) this.offsets.set(path.join(this.dir, f), statSync(path.join(this.dir, f)).size)
      } catch (err) {
        this.log(`hook watcher could not read ${this.dir} at start: ${String(err)}`)
      }
    }
    this.stopped = false
    this.arm()
    // unref: a timer whose only job is to catch up must never be the reason the process stays alive.
    this.sweeper = setInterval(() => void this.sweep(), this.sweepMs)
    this.sweeper.unref?.()
  }

  stop(): void {
    this.stopped = true
    this.drop()
    if (this.sweeper) clearInterval(this.sweeper)
    this.sweeper = null
  }

  /**
   * Drains every session file, whether or not `fs.watch` said anything about it.
   *
   * **Why a sweep exists at all.** `fs.watch` does not merely deliver late, it sometimes does not
   * deliver: measured on macOS, with ten processes each holding a watcher, a file was created and
   * appended to and no callback arrived in 45 seconds — `watch()` had armed without error and the
   * file was there. Nothing else calls `drain`, so a dropped notification means those bytes wait for
   * the *next* write to that file to carry them up.
   *
   * Usually that next write comes and the loss is only lateness. The case that does not heal is the
   * last line a session ever writes — its `Stop`, the hook that says the turn is over. There is no
   * `SessionEnd` hook installed (statusline.ts), so nothing follows it: attention keeps the session
   * on `working` and Slack never posts the summary. The app shows a session still running that
   * finished minutes ago. This sweep is the path that closes that.
   *
   * It cannot double-report: `drain` reads from each file's stored offset and advances it, so a file
   * with nothing new costs one `open`+`stat` and returns. That is also why the sweep can be blunt —
   * every file, every time — rather than trying to work out which file was missed.
   *
   * Never rejects, for the same reason `drain` never does: it is called from a timer with no one to
   * catch it, so a throw here would be an unhandled rejection in the main process.
   */
  async sweep(): Promise<void> {
    // The watch's identity, once a sweep (one access and one stat): the event path above is not the only
    // guard, since a folder replaced without a storm would otherwise pass for good. A watch dropped
    // because its folder went, or one that could not start, is armed again here.
    // Read off the thread (second pass C2-7), as every other watcher's sweep is.
    const id = await dirIdentityAsync(this.dir)
    if (!this.stopped) {
      this.recheck(id)
      this.arm(id)
    }
    let names: string[]
    try {
      names = await fs.readdir(this.dir)
      this.sweepFailing = false
    } catch (err) {
      // The directory is recreated on every launch (StatusLineManager.init), so a miss here is a
      // real oddity rather than a normal state — worth a line, not worth throwing over. One line while it
      // lasts: a Host that spawns nothing itself may have no such folder at all, and the sweep runs every
      // 10 s (observe mode final review).
      if (!this.sweepFailing) this.log(`hook sweep failed to read ${this.dir}: ${err instanceof Error ? err.message : String(err)}`)
      this.sweepFailing = true
      return
    }
    // Sequential on purpose: opening every session's file at once buys nothing on a path that is
    // already the slow fallback, and keeps the sweep from competing with the session doing the work.
    for (const name of names) if (this.reads(name)) await this.drain(path.join(this.dir, name))
  }

  /** positional-reads only the newly appended bytes, then parses and calls cb for complete lines only. Anything after
   *  the last newline (the part the capture may still be writing) is deferred to the next call. The file is append-only,
   *  so the byte offset is stable, and the whole file is not re-read on every event, which keeps it O(delta) even in
   *  long sessions. The offset only advances to the last \n (0x0A, a single byte) in the buffer, which makes it safe on
   *  multi-byte (e.g. Korean) character boundaries. */
  async drain(filePath: string): Promise<void> {
    if (!this.reads(path.basename(filePath))) return
    if (this.draining.has(filePath)) {
      this.pending.add(filePath)
      return
    }
    this.draining.add(filePath)
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined
    try {
      // Swallows every open/stat/read failure — watcher errors are only logged and must not block the session.
      // This is fire-and-forget (void drain), so anything escaping here becomes an unhandled rejection in the main process.
      handle = await fs.open(filePath, 'r')
      const size = (await handle.stat()).size
      let start = this.offsets.get(filePath) ?? 0
      if (size < start) {
        // The file shrank or was replaced (violating the append-only assumption) — re-read from the start
        start = 0
        this.offsets.set(filePath, 0)
      }
      const length = size - start
      if (length <= 0) return // No new data
      const buffer = Buffer.alloc(length)
      await handle.read(buffer, 0, length, start)
      const lastNlByte = buffer.lastIndexOf(0x0a) // '\n' — a single byte, so multi-byte boundaries stay safe
      if (lastNlByte === -1) return // No complete line — the offset does not advance, deferred to the next call
      this.offsets.set(filePath, start + lastNlByte + 1)
      const sessionId = path.basename(filePath, this.opts.audit === true ? AUDIT_HOOK_EVENTS : '.jsonl')
      // lastNlByte points at a \n, so the subarray ends on a complete UTF-8 boundary
      for (const line of buffer.subarray(0, lastNlByte).toString('utf8').split('\n')) {
        const t = line.trim()
        if (!t) continue
        try {
          this.cb(sessionId, JSON.parse(t))
        } catch {
          this.log(foreignLine('hook event parse skipped: a hook', firstWords(t, 120)))
        }
      }
    } catch {
      // open/stat/read failures pass silently (the same as the readFile().catch(()=>null) before the refactor).
      // drain runs on every event, so a file-delete event could turn a log here into spam — hence no log.
    } finally {
      try {
        await handle?.close()
      } catch {
        /* A failed fd cleanup is ignored — it does not affect the result */
      }
      this.draining.delete(filePath)
      if (this.pending.delete(filePath)) void this.drain(filePath)
    }
  }
}
