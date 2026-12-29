// An agent's conversation as the turns the conversation view draws (core/history/convTypes.ts), from where that agent keeps it.
// An open one is asked for every few seconds, so it is read again only when its file changed.
import * as fs from 'node:fs'
import { homeOf } from '../agents/homeSignIn'
import type { ConvTurn, ToolPart } from '../history/convTypes'
import { agyEntries, agyHome, agyTranscriptPath } from './agyStore'
import { HOME_STORES } from './homeStores'
import { opencodeDbPath, opencodeEntries } from './opencodeStore'
import { isConversationId, isObj, type Entry, type Log } from './storeFiles'
import type { AgentHistoryKind } from './types'

/** A conversation, and where to look for it: `env` is the one its session was started with, `ownDir` the folder of its account,
 *  null for the PC's own. */
export interface ConversationAt {
  kind: AgentHistoryKind
  id: string
  env: Record<string, string | undefined>
  homedir: string
  ownDir: string | null
}

export interface AgentConversationReader {
  /** The whole of it, oldest first; null when there is none, or, told in the log, when it cannot be read. */
  read(at: ConversationAt): Promise<{ turns: ConvTurn[] } | null>
  /** What was said last in it, and when it last went on. */
  last(at: ConversationAt): Promise<{ text?: string; at: string } | null>
}

/** How many turns a page of a conversation holds. */
const CONVERSATION_PAGE_TURNS = 100

/** The newest page of a conversation held whole, or the one before the turn numbered `before`. */
export function conversationPage(turns: readonly ConvTurn[], before?: number): { turns: ConvTurn[]; from: number; more: boolean } {
  const end = before === undefined ? turns.length : Math.max(0, Math.min(Math.floor(before), turns.length))
  const from = Math.max(0, end - CONVERSATION_PAGE_TURNS)
  return { turns: turns.slice(from, end), from, more: from > 0 }
}

/** What a tool acted on is under one of these, whichever agent calls it. Letters only, so `file_path` and `FilePath` are one. */
const TARGETS = ['command', 'commandline', 'filepath', 'path', 'targetfile', 'absolutepath', 'directorypath', 'pattern', 'query', 'url']

/** What a tool acted on, in one string; with none of the names above, the first text it was given. */
function targetOf(input: unknown): string {
  if (!isObj(input)) return ''
  const texts = Object.entries(input).flatMap(([k, v]) => (typeof v === 'string' ? [{ name: k.toLowerCase().replace(/[^a-z]/g, ''), v }] : []))
  return (TARGETS.map((t) => texts.find((x) => x.name === t)).find((x) => x !== undefined) ?? texts[0])?.v ?? ''
}

/** Each of the person's messages is a turn, and all that came of it until the next one is another. */
function turnsOf(id: string, entries: readonly Entry[]): ConvTurn[] {
  const turns: ConvTurn[] = []
  const tools = new Map<string, ToolPart>()
  const turnFor = (role: ConvTurn['role'], timestamp: string | undefined): ConvTurn => {
    const last = turns.at(-1)
    if (role === 'assistant' && last?.role === 'assistant') return last
    const turn: ConvTurn = { id: `${id}:${turns.length}`, role, parts: [], ...(timestamp !== undefined ? { timestamp } : {}) }
    turns.push(turn)
    return turn
  }
  for (const e of entries) {
    if (e.kind === 'said') turnFor(e.role, e.timestamp).parts.push({ kind: 'text', text: e.text })
    else if (e.kind === 'result') {
      const tool = tools.get(e.id)
      if (tool) tool.outcome = { ok: e.ok, detail: '' }
    } else if (!tools.has(e.id)) {
      const tool: ToolPart = { kind: 'tool', id: e.id, name: e.name, target: targetOf(e.input), outcome: null }
      tools.set(e.id, tool)
      turnFor('assistant', e.timestamp).parts.push(tool)
    }
  }
  return turns
}

function fileOf(at: ConversationAt): Promise<string | null> {
  if (!isConversationId(at.id)) return Promise.resolve(null)
  if (at.kind === 'antigravity') return Promise.resolve(agyTranscriptPath(agyHome(at.homedir, at.ownDir), at.id))
  if (at.kind === 'opencode') return Promise.resolve(opencodeDbPath(at.env, at.homedir))
  return HOME_STORES[at.kind].fileOf(homeOf(at.kind, at.env, at.homedir, at.ownDir), at.id)
}

const entriesOf = (kind: AgentHistoryKind, file: string, id: string): Promise<Entry[]> =>
  kind === 'antigravity' ? agyEntries(file) : kind === 'opencode' ? opencodeEntries(file, id) : HOME_STORES[kind].entries(file, id)

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT'

/** What changes when more is written to a file: a database's own, or its write-ahead log's. Null when it is not there. */
async function stampOf(file: string): Promise<{ stamp: string; changed: string } | null> {
  const [of, wal] = await Promise.all([file, `${file}-wal`].map((f) => fs.promises.stat(f).catch((e: unknown) => (isMissing(e) ? null : Promise.reject(e)))))
  if (!of) return null
  return { stamp: [of, wal].map((s) => (s ? `${s.size}:${s.mtimeMs}` : '-')).join(' '), changed: of.mtime.toISOString() }
}

/** How many conversations are kept whole: those a person has open. Of the others only what a list says is. */
const OPEN_MAX = 4
/** A conversation is read for at most one part in this many of the time: OpenCode's and Hermes's are in one database with all
 *  the others, which is copied whole to be read. */
const REST = 10
/** One that could not be read is tried again after this: what kept it may be gone with nothing written to it. */
const RETRY_MS = 10_000

interface Known {
  /** Its file as it was read; none when it could not be. */
  stamp: string
  /** When it may be read again, though it changed. */
  again: number
  /** Null when it could not be read. */
  last: { text?: string; at: string } | null
}

export function createConversationReader(o: { log?: Log; now?: () => number } = {}): AgentConversationReader {
  const now = o.now ?? Date.now
  const known = new Map<string, Known>()
  const open = new Map<string, ConvTurn[]>()
  /** What each file is being read for. One at a time: the next one asking may find it read. */
  const reading = new Map<string, Promise<unknown>>()

  const keepOpen = (key: string, turns: ConvTurn[]): void => {
    open.delete(key)
    open.set(key, turns)
    for (const oldest of [...open.keys()].slice(0, -OPEN_MAX)) open.delete(oldest)
  }

  async function look(at: ConversationAt, file: string, whole: boolean): Promise<{ known: Known; turns: ConvTurn[] } | null> {
    const key = `${file}\n${at.id}`
    const was = known.get(key)
    try {
      const is = await stampOf(file)
      if (is === null) {
        known.delete(key)
        open.delete(key)
        return null
      }
      const held = open.get(key)
      if (was && (was.stamp === is.stamp || now() < was.again)) {
        if (was.last === null) return null
        if (held) keepOpen(key, held)
        if (held || !whole) return { known: was, turns: held ?? [] }
      }
      const started = now()
      const entries = await entriesOf(at.kind, file, at.id)
      const turns = turnsOf(at.id, entries)
      const text = entries.reduce<string | undefined>((last, e) => (e.kind === 'said' ? e.text : last), undefined)
      const when = entries.reduce<string | undefined>((last, e) => (e.kind === 'result' ? last : (e.timestamp ?? last)), undefined)
      const ended = now()
      const next: Known = { stamp: is.stamp, again: ended + (ended - started) * REST, last: { ...(text !== undefined ? { text } : {}), at: when ?? is.changed } }
      known.set(key, next)
      // One that is open stays the newest there is, whoever asked
      if (whole || held) keepOpen(key, turns)
      return { known: next, turns }
    } catch (e) {
      if (was === undefined || was.last !== null) o.log?.(`agent history: could not read the conversation ${at.id}: ${messageOf(e)}`)
      known.set(key, { stamp: '', again: now() + RETRY_MS, last: null })
      open.delete(key)
      return null
    }
  }

  async function ask(at: ConversationAt, whole: boolean): ReturnType<typeof look> {
    const file = await fileOf(at).catch((e: unknown) => {
      o.log?.(`agent history: could not look for the conversation ${at.id}: ${messageOf(e)}`)
      return null
    })
    if (file === null) return null
    const mine = (reading.get(file) ?? Promise.resolve()).then(() => look(at, file, whole))
    reading.set(file, mine)
    try {
      return await mine
    } finally {
      if (reading.get(file) === mine) reading.delete(file)
    }
  }

  return {
    read: async (at) => {
      const r = await ask(at, true)
      return r && { turns: r.turns }
    },
    last: async (at) => (await ask(at, false))?.known.last ?? null
  }
}
