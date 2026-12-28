// An ACP session's event journal under the profile (spec 3.4, S5 Task 5): JSON lines in `<dir>/events.jsonl`, rotated
// over `<dir>/events.1.jsonl`, so a session keeps at most two segments of JOURNAL_SEGMENT_MAX_BYTES (Review Focus 1).
// Crash-safe in the sense a line journal can be: every line is appended whole or not at all as far as a reader is
// concerned, since a torn line (a crash or a failed write mid-line) is skipped on read and never joined to the next one.
// A write that fails never reaches the caller: the first failure of each cause is logged and the journal says it is
// incomplete (Review Focus 4). A journal folder deleted under the Host is made again for the line that found it gone.
import { promises as nodeFs } from 'node:fs'
import path from 'node:path'
import { redactAgentText, TURN_TEXT_MAX } from '../acp/shared'
import { redactCutOff, unfinishedSecretAt } from '../remote/redact'
import { ENVELOPE_SCHEMA_VERSION, type EnvelopeDraft, type MessageDelta, type ProviderEventEnvelope } from './envelope'

export const JOURNAL_SEGMENT_MAX_BYTES = 4 * 1024 * 1024
export const DELTA_FLUSH_MS = 100
export const DELTA_MERGE_MAX_CHARS = 65_536
export type JournalFs = Pick<typeof import('node:fs').promises, 'appendFile' | 'rename' | 'stat' | 'readFile' | 'mkdir'>

export interface SessionJournal {
  /** `d`'s written envelope: the line it went out in. null while a delta is held for merging, and for a delta whose text
   *  is still held after the lines this call wrote. A held delta's line is written later (by the timer, the next other
   *  kind, flush or close), and `version()` changes then. Every line, those included, reaches the `onWrite` option.
   *  A message's end that may be the first half of a secret stays held until more of it comes or it is over. */
  append(d: EnvelopeDraft): ProviderEventEnvelope | null
  /** Writes what is held under the old generation first; the sequence restarts at 1. */
  setGeneration(g: number): void
  /** `${generation}:${lastSequence}`, changes on every write. */
  version(): string
  /** Writes what is held (but for what may be half a secret), then waits for every line already given to the disk. Never
   *  rejects. */
  flush(): Promise<void>
  /** Writes all that is held and waits as flush does; deltas appended after close are written at once, never held. */
  close(): Promise<void>
  /** An append failed since open: a write threw, or an event could not be written as it was. */
  readonly incomplete: boolean
}

const CURRENT = 'events.jsonl'
const OLDER = 'events.1.jsonl'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const isMissing = (err: unknown): boolean => isObj(err) && err.code === 'ENOENT'
/** A failure's cause for the once-per-cause log: the system error code (ENOSPC, EACCES, ...) when there is one. */
const causeOf = (err: unknown): string => (isObj(err) && typeof err.code === 'string' ? err.code : 'error')

const isEnvelope = (v: unknown): v is ProviderEventEnvelope =>
  isObj(v) && typeof v.eventId === 'string' && typeof v.kind === 'string' && Number.isInteger(v.generation) && Number.isInteger(v.sequence)

const isDelta = (p: unknown): p is MessageDelta =>
  isObj(p) && (p.role === 'user' || p.role === 'assistant') && typeof p.text === 'string' &&
  (p.messageId === undefined || typeof p.messageId === 'string')

/** Every whole envelope in a segment's text. A line that does not parse (a torn last line) is skipped, wherever it is. */
function envelopesOf(text: string | null): ProviderEventEnvelope[] {
  if (text === null) return []
  const out: ProviderEventEnvelope[] = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let v: unknown
    try {
      v = JSON.parse(line)
    } catch {
      continue
    }
    if (isEnvelope(v)) out.push(v)
  }
  return out
}

async function readText(fs: Pick<JournalFs, 'readFile'>, file: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(file)
  } catch (err) {
    if (isMissing(err)) return null
    throw err
  }
}

/** How much of a message's last written text the next line of the same message is redacted with. */
const REDACT_OVERLAP_CHARS = 256
const MARKER = '[redacted]'
/** The kinds that come while a message is still being said: a held end stays held over them. Any other ends the message,
 *  so that its last words are not shown after the tool or the question they led to. */
const WITHIN_MESSAGE: ReadonlySet<string> = new Set(['tool.updated', 'tool.result', 'usage.updated', 'config.updated', 'plan.updated', 'notice'])

/** The last `n` characters of `s`, never starting inside a surrogate pair. */
function lastChars(s: string, n: number): string {
  if (s.length <= n) return s
  const c = s.charCodeAt(s.length - n)
  return s.slice(c >= 0xdc00 && c <= 0xdfff ? s.length - n + 1 : s.length - n)
}

/** Where to cut a text of at least `n` characters into a first piece of at most `n`, never inside a surrogate pair. */
function cutAt(s: string, n: number): number {
  const c = s.charCodeAt(n - 1)
  return c >= 0xd800 && c <= 0xdbff ? n - 1 : n
}

/** The journal of both segments, oldest first. `trimmed`: the older segment exists and does not start at the session's
 *  first event (sequence 1 of generation 1), so earlier events were rotated away. The current segment is read first: a
 *  rotation between the two reads then shows a segment twice (dropped here by eventId) rather than not at all. */
export async function readJournal(dir: string): Promise<{ events: ProviderEventEnvelope[]; trimmed: boolean }> {
  const current = await readText(nodeFs, path.join(dir, CURRENT))
  const older = await readText(nodeFs, path.join(dir, OLDER))
  const olderEvents = envelopesOf(older === null ? null : older.toString('utf8'))
  const seen = new Set<string>()
  const events: ProviderEventEnvelope[] = []
  for (const e of [...olderEvents, ...envelopesOf(current === null ? null : current.toString('utf8'))]) {
    if (seen.has(e.eventId)) continue
    seen.add(e.eventId)
    events.push(e)
  }
  const first = olderEvents[0]
  const trimmed = older !== null && !(first !== undefined && first.generation === 1 && first.sequence === 1)
  return { events, trimmed }
}

interface Held {
  messageId?: string
  role: 'user' | 'assistant'
  turnId?: string
  replayed: boolean
  text: string
  occurredAt: string
}

export async function openSessionJournal(
  dir: string,
  o: {
    sessionId: string; providerId: string; runtimeId: string; generation: number; now?(): Date; log(m: string): void; fs?: JournalFs
    /** Each line once it is on the disk (its append succeeded), in sequence order: held deltas the timer, the next kind,
     *  flush or close wrote, and the notices that replaced an event, included. Not called for a line whose write failed.
     *  A listener that throws stops nothing. */
    onWrite?(e: ProviderEventEnvelope): void
  }
): Promise<SessionJournal> {
  const fs = o.fs ?? nodeFs
  const now = o.now ?? ((): Date => new Date())
  const currentPath = path.join(dir, CURRENT)
  const olderPath = path.join(dir, OLDER)

  let incomplete = false
  const logged = new Set<string>()
  const fail = (cause: string, what: string, err?: unknown): void => {
    incomplete = true
    if (logged.has(cause)) return
    logged.add(cause)
    try {
      o.log(`acp journal ${o.sessionId}: ${what}${err === undefined ? '' : ` (${errText(err)})`}; this session's record may be incomplete`)
    } catch {
      // A log that throws is no reason for the caller's turn to fail
    }
  }

  // The bytes in events.jsonl, as far as this journal knows; null after a failed write, when it is read again before the
  // next one (a write that failed may have left part of its line)
  let size: number | null = 0
  // The file does not end with a line end (a torn last line): the next line starts on a new one
  let needsNewline = false
  let sequence = 0
  try {
    await fs.mkdir(dir, { recursive: true })
    const current = await readText(fs, currentPath)
    const older = await readText(fs, olderPath)
    if (current !== null) {
      size = current.length
      needsNewline = current.length > 0 && current[current.length - 1] !== 0x0a
    }
    const all = [...envelopesOf(older === null ? null : older.toString('utf8')), ...envelopesOf(current === null ? null : current.toString('utf8'))]
    for (const e of all) if (e.generation === o.generation && e.sequence > sequence) sequence = e.sequence
  } catch (err) {
    size = null
    fail(causeOf(err), 'opening the journal', err)
  }

  let generation = o.generation
  let held: Held | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let chain: Promise<void> = Promise.resolve()
  let closed = false

  /** Appends `line` to events.jsonl, after rotating it when the line would take it past a segment. */
  async function place(line: string): Promise<void> {
    if (size === null) {
      try {
        size = (await fs.stat(currentPath)).size
        needsNewline = size > 0
      } catch (err) {
        if (!isMissing(err)) throw err
        size = 0
        needsNewline = false
      }
    }
    let text = needsNewline ? `\n${line}` : line
    let bytes = Buffer.byteLength(text)
    if (size > 0 && size + bytes > JOURNAL_SEGMENT_MAX_BYTES) {
      await fs.rename(currentPath, olderPath)
      size = 0
      text = line
      bytes = Buffer.byteLength(line)
    }
    await fs.appendFile(currentPath, text)
    size += bytes
    needsNewline = false
  }

  async function put(line: string, e: ProviderEventEnvelope): Promise<void> {
    try {
      try {
        await place(line)
      } catch (err) {
        if (!isMissing(err)) throw err
        // The journal folder (or its file) was deleted under the Host: made again, and the line tried once more
        await fs.mkdir(dir, { recursive: true })
        size = 0
        needsNewline = false
        await place(line)
      }
    } catch (err) {
      size = null
      fail(causeOf(err), 'writing an event', err)
      return
    }
    try {
      o.onWrite?.(e)
    } catch {
      // A listener that throws is no reason to stop journaling
    }
  }

  /** Gives `d` the next sequence and queues its line. An event that cannot be serialized, or whose line alone would not
   *  fit in a segment, is replaced in its place by a notice naming its kind, and the journal is marked incomplete. */
  function write(kind: string, payload: unknown, turnId: string | undefined, replayed: boolean, occurredAt: string): ProviderEventEnvelope {
    sequence += 1
    const head = {
      schemaVersion: ENVELOPE_SCHEMA_VERSION, eventId: `${o.sessionId}:${generation}:${sequence}`, sessionId: o.sessionId,
      providerId: o.providerId, runtimeId: o.runtimeId, generation, sequence, ...(turnId !== undefined ? { turnId } : {}), occurredAt
    }
    const tail = replayed ? { replayed: true } : {}
    let e: ProviderEventEnvelope = { ...head, kind, payload, ...tail }
    let line: string | null
    try {
      line = `${JSON.stringify(e)}\n`
    } catch {
      line = null
    }
    if (line === null || Buffer.byteLength(line) > JOURNAL_SEGMENT_MAX_BYTES) {
      fail(line === null ? 'unserializable' : 'oversize', `a ${kind} event ${line === null ? 'could not be serialized' : 'is larger than a journal segment'} and was not recorded`)
      e = { ...head, kind: 'notice', payload: { cause: 'unrecorded-event', kind }, ...tail }
      line = `${JSON.stringify(e)}\n`
    }
    const ready = line
    const written = e
    chain = chain.then(() => put(ready, written))
    return e
  }

  // The last REDACT_OVERLAP_CHARS of the message this journal wrote last: in memory only
  let lastText: { key: string; tail: string } | null = null
  const keyOf = (h: Held): string => JSON.stringify([h.messageId ?? null, h.role, h.turnId ?? null, h.replayed])

  const priorOf = (h: Held): string => (lastText !== null && lastText.key === keyOf(h) ? lastText.tail : '')

  /** How much of `piece` can be written: up to where a secret may begin that `piece` does not end. */
  const writable = (h: Held, piece: string): number => {
    const prior = priorOf(h)
    return Math.max(0, unfinishedSecretAt(prior + piece) - prior.length)
  }

  /** A held message's text as one line, redacted behind the last line's tail, so that a name on that line
   *  (`password: `) hides the value on this one: what is written is what follows that tail's own redaction. Where a secret
   *  began in the tail itself, its first letters too few to tell, the line goes on from the marker that hides the rest.
   *  `over`: nothing more of the message comes, so a secret it ends inside of is hidden as well. */
  const writeDelta = (h: Held, piece: string, over = false): ProviderEventEnvelope => {
    const key = keyOf(h)
    const prior = priorOf(h)
    const redacted = (s: string): string => redactAgentText(over ? redactCutOff(s) : s, TURN_TEXT_MAX)
    let text: string | null = null
    if (prior !== '') {
      const before = redactAgentText(prior, TURN_TEXT_MAX)
      const joined = redacted(prior + piece)
      let same = 0
      while (same < before.length && before[same] === joined[same]) same++
      const marker = joined.lastIndexOf(MARKER, same)
      if (same === before.length || (marker !== -1 && same < marker + MARKER.length)) text = joined.slice(same)
    }
    if (text === null) text = redacted(piece)
    // As it was said when the message seemed over: should it go on after all, its next words may end a secret cut off here
    lastText = { key, tail: lastChars(prior + (over ? piece : text), REDACT_OVERLAP_CHARS) }
    const payload: MessageDelta = { ...(h.messageId !== undefined ? { messageId: h.messageId } : {}), role: h.role, text }
    return write('message.delta', payload, h.turnId, h.replayed, h.occurredAt)
  }

  const stopTimer = (): void => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  /** Writes what is held: all of it when the message is `over`, else up to what may be half a secret. */
  const release = (over: boolean): void => {
    stopTimer()
    const h = held
    if (h === null) return
    const n = over ? h.text.length : writable(h, h.text)
    const piece = h.text.slice(0, n)
    h.text = h.text.slice(n)
    if (h.text === '') held = null
    if (piece !== '') writeDelta(h, piece, over)
  }

  function hold(d: EnvelopeDraft, p: MessageDelta, occurredAt: string): ProviderEventEnvelope | null {
    const replayed = d.replayed === true
    if (held !== null && !(held.messageId === p.messageId && held.role === p.role && held.turnId === d.turnId && held.replayed === replayed)) release(true)
    held ??= { ...(p.messageId !== undefined ? { messageId: p.messageId } : {}), role: p.role, ...(d.turnId !== undefined ? { turnId: d.turnId } : {}), replayed, text: '', occurredAt }
    const h = held
    if (timer === null) {
      h.occurredAt = occurredAt
      if (!closed) {
        timer = setTimeout(() => {
          timer = null
          release(false)
        }, DELTA_FLUSH_MS)
        timer.unref?.()
      }
    }
    h.text += p.text
    let out: ProviderEventEnvelope | null = null
    while (h.text.length >= DELTA_MERGE_MAX_CHARS) {
      const max = cutAt(h.text, DELTA_MERGE_MAX_CHARS)
      // A secret that stands across the cut goes whole to the next line
      const n = writable(h, h.text.slice(0, max)) || max
      out = writeDelta(h, h.text.slice(0, n))
      h.text = h.text.slice(n)
    }
    if (h.text === '' || closed) {
      stopTimer()
      held = null
      if (h.text !== '') out = writeDelta(h, h.text, true)
    }
    return out
  }

  return {
    append(d) {
      try {
        const occurredAt = now().toISOString()
        if (d.kind === 'message.delta' && isDelta(d.payload)) return hold(d, d.payload, occurredAt)
        release(!WITHIN_MESSAGE.has(d.kind))
        return write(d.kind, d.payload, d.turnId, d.replayed === true, occurredAt)
      } catch (err) {
        fail(causeOf(err), `journaling a ${String(d?.kind)} event`, err)
        return null
      }
    },
    setGeneration(g) {
      release(true)
      generation = g
      sequence = 0
      lastText = null
    },
    version: () => `${generation}:${sequence}`,
    async flush() {
      release(false)
      await chain
    },
    async close() {
      closed = true
      release(true)
      await chain
    },
    get incomplete() {
      return incomplete
    }
  }
}
