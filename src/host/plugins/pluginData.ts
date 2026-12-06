// Where a plugin's settings and secrets are kept (SDK + Plugin spec §23-§24; plugin runtime design P4, slice 2c):
// plain setting values in `<profile>/plugins/settings/<folder>.json`, written by the Host alone; secret settings and the
// secrets the plugin keeps itself in a SecretStore of its own at `<profile>/plugins/secrets/<folder>/` (owner-only
// files, checked on every read). The two kinds share the store under prefixes, so neither can name the other's. An
// event plugin's place in the event log is `<profile>/plugins/cursors/<folder>.json` (plugin Phase 3 N6).
import { promises as fs } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { openSecretStore } from '../../core/secrets/secretStore'
import { EVENT_ID } from '../../core/events/eventRing'
import { moveRetrying } from './moves'
import { isSource, pluginsRoot, type PluginRecord } from './registry'

export const settingsFile = (profileDir: string, folder: string): string => path.join(pluginsRoot(profileDir), 'settings', `${folder}.json`)
export const secretsDir = (profileDir: string, folder: string): string => path.join(pluginsRoot(profileDir), 'secrets', folder)
export const cursorFile = (profileDir: string, folder: string): string => path.join(pluginsRoot(profileDir), 'cursors', `${folder}.json`)
/** The origins each panel-entered secret is bound to (PE-B part 1); the values stay in the plugin's SecretStore. */
export const panelBindingsFile = (profileDir: string, folder: string): string => path.join(pluginsRoot(profileDir), 'panel', `${folder}.json`)
/** A plugin's lasting panel state (PE-B part 1). */
export const storageFile = (profileDir: string, folder: string): string => path.join(pluginsRoot(profileDir), 'storage', `${folder}.json`)
/** What agents asked of the plugin (plugin agent tools design §5, agentCalls.ts). */
export const agentCallsFile = (profileDir: string, folder: string): string => path.join(pluginsRoot(profileDir), 'agent-calls', `${folder}.jsonl`)

const VERSION = 1

/** A settings file that is there and cannot be read: refused, never read as empty, so the plugin is not started with
 *  values it was never given. A write replaces it whole, which is how `plugins configure` repairs it. */
export class PluginSettingsUnreadable extends Error {
  readonly code = 'PLUGIN_SETTINGS_UNREADABLE'
}

/** A secret name or value a plugin may not use. */
export class PluginSecretRefused extends Error {
  readonly code = 'PLUGIN_SECRET_REFUSED'
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export async function readSettings(profileDir: string, folder: string): Promise<Record<string, unknown>> {
  const file = settingsFile(profileDir, folder)
  let text: string
  try {
    text = await fs.readFile(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw e
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new PluginSettingsUnreadable(`${file} is not JSON; set the plugin's settings again to rewrite it`)
  }
  if (!isObject(parsed) || parsed.version !== VERSION || !isObject(parsed.values))
    throw new PluginSettingsUnreadable(`${file} is not a version ${VERSION} settings file; set the plugin's settings again to rewrite it`)
  return parsed.values
}

/** Writes `value` as the whole of `file`, through a temp file and a move, so a reader never sees half of it. */
export async function writeWhole(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  try {
    await moveRetrying(tmp, file)
  } catch (e) {
    await fs.rm(tmp, { force: true })
    throw e
  }
}

export async function writeSettings(profileDir: string, folder: string, values: Record<string, unknown>): Promise<void> {
  await writeWhole(settingsFile(profileDir, folder), { version: VERSION, values })
}

/** A cursor file that is there and cannot be read: the deliverer goes on from now and writes it again. */
export class PluginCursorUnreadable extends Error {
  readonly code = 'PLUGIN_CURSOR_UNREADABLE'
}

/** Where an event plugin's deliverer keeps its place in the event log (plugin Phase 3 N6): the id of the last event it
 *  handed over or gave up. */
export interface CursorStore {
  /** The cursor, or null when there is none yet. Throws PluginCursorUnreadable when the file holds no cursor. */
  read(): Promise<string | null>
  write(cursor: string): Promise<void>
}

export function pluginCursor(profileDir: string, folder: string): CursorStore {
  const file = cursorFile(profileDir, folder)
  return {
    read: async () => {
      let text: string
      try {
        text = await fs.readFile(file, 'utf8')
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        throw new PluginCursorUnreadable(`${file} is not JSON`)
      }
      if (!isObject(parsed) || parsed.version !== VERSION || typeof parsed.cursor !== 'string' || !EVENT_ID.test(parsed.cursor))
        throw new PluginCursorUnreadable(`${file} is not a version ${VERSION} cursor file`)
      return parsed.cursor
    },
    write: (cursor) => writeWhole(file, { version: VERSION, cursor })
  }
}

/** One kind of entry in a plugin's store: its names, without the prefix that keeps the kinds apart. */
export interface SecretSpace {
  get(name: string): Promise<string | undefined>
  set(name: string, value: string): Promise<void>
  delete(name: string): Promise<void>
  names(): Promise<string[]>
}

/** The longest secret name, and the longest value, in characters: docs/plugins.md and the SDK's types say both. */
export const SECRET_NAME_MAX = 73
export const SECRET_VALUE_MAX = 64 * 1024
/** A name a plugin can give: what the store accepts after the prefix, and nothing that could leave the folder. */
const NAME = new RegExp(`^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,${SECRET_NAME_MAX - 1}}$`)

/** `panel`: the secrets a person entered for the plugin's panels (PE-B part 1), which a panel names by reference and
 *  never reads. */
export type PluginSecrets = { secret: SecretSpace; setting: SecretSpace; panel: SecretSpace; values(): Promise<string[]> }

/** The store of each plugin folder (5d, from the performance review): a store caches the ACL and SID checks Windows
 *  needs (icacls and whoami, three processes), so one opened per call ran them on every secret a plugin read. */
const opened = new Map<string, PluginSecrets>()

/** A plugin's secret store, one per folder for as long as the plugin's data is kept (forgetPluginData lets it go). */
export function pluginSecrets(profileDir: string, folder: string): PluginSecrets {
  const key = secretsDir(profileDir, folder)
  let store = opened.get(key)
  if (store === undefined) {
    store = openPluginSecrets(profileDir, folder)
    opened.set(key, store)
  }
  return store
}

function openPluginSecrets(profileDir: string, folder: string): PluginSecrets {
  const dir = secretsDir(profileDir, folder)
  const store = openSecretStore({ dir, profileDir })
  const exists = (): Promise<boolean> => fs.stat(dir).then((s) => s.isDirectory(), () => false)
  const all = async (): Promise<string[]> => ((await exists()) ? store.withLock((tx) => tx.list()) : [])
  const space = (prefix: string): SecretSpace => {
    // A name is a file, and Windows folds case and drops a trailing dot: `Token` and `token`, `a.` and `a`, would be one
    // file there and two elsewhere, so a name is kept folded and a trailing dot refused (2c final review M10).
    const checked = (name: unknown): string => {
      if (typeof name !== 'string' || !NAME.test(name) || name.endsWith('.'))
        throw new PluginSecretRefused(`${String(name)} is not a secret name (letters, digits, _, - and ., at most ${SECRET_NAME_MAX}, not starting or ending with .)`)
      return `${prefix}${name.toLowerCase()}`
    }
    return {
      get: async (name) => (await store.read(checked(name))) ?? undefined,
      set: async (name, value) => {
        const key = checked(name)
        if (typeof value !== 'string') throw new PluginSecretRefused('a plugin secret is text')
        if (value.length > SECRET_VALUE_MAX) throw new PluginSecretRefused(`a plugin secret holds at most ${SECRET_VALUE_MAX} characters`)
        await store.withLock((tx) => tx.write(key, value))
      },
      delete: async (name) => {
        const key = checked(name)
        if (await exists()) await store.withLock((tx) => tx.remove(key))
      },
      names: async () => (await all()).filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length)).sort()
    }
  }
  return {
    secret: space('secret-'),
    setting: space('setting-'),
    panel: space('panel-'),
    values: async () => {
      const out: string[] = []
      for (const n of await all()) {
        const v = await store.read(n)
        if (v !== null) out.push(v)
      }
      return out
    }
  }
}

/** Each file's writes, one after another: the plugin manager (a revoke) and the panel broker (a secret entered) write
 *  the same bindings file from two queues, and a read, change and write of one must not cross the other's. */
const chains = new Map<string, Promise<unknown>>()
function inOrder<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const run = (chains.get(file) ?? Promise.resolve()).then(fn, fn)
  const settled = run.catch(() => {})
  chains.set(file, settled)
  void settled.then(() => {
    if (chains.get(file) === settled) chains.delete(file)
  })
  return run
}

/** A JSON file of this kind, or null when it is not there or cannot be read: a broken one is written whole again at the
 *  next change. Neither kind is worth refusing over: a panel secret left unbound is refused, never sent wide. */
async function readKind(file: string, field: 'secrets' | 'values'): Promise<Record<string, unknown> | null> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return null
  }
  return isObject(parsed) && parsed.version === VERSION && isObject(parsed[field]) ? (parsed[field] as Record<string, unknown>) : null
}

export type PanelBindings = Record<string, { origins: string[] }>

export async function readPanelBindings(profileDir: string, folder: string): Promise<PanelBindings> {
  const raw = (await readKind(panelBindingsFile(profileDir, folder), 'secrets')) ?? {}
  const out: PanelBindings = {}
  for (const [name, b] of Object.entries(raw))
    if (isObject(b) && Array.isArray(b.origins)) out[name] = { origins: b.origins.filter((o): o is string => typeof o === 'string') }
  return out
}

export function writePanelBindings(profileDir: string, folder: string, bindings: PanelBindings): Promise<void> {
  const file = panelBindingsFile(profileDir, folder)
  return inOrder(file, () => writeWhole(file, { version: VERSION, secrets: bindings }))
}

/** Reads, changes and writes the bindings as one step against every other write of them. */
export function updatePanelBindings(profileDir: string, folder: string, change: (b: PanelBindings) => PanelBindings): Promise<PanelBindings> {
  const file = panelBindingsFile(profileDir, folder)
  return inOrder(file, async () => {
    const next = change(await readPanelBindings(profileDir, folder))
    await writeWhole(file, { version: VERSION, secrets: next })
    return next
  })
}

/** A write the panel store refuses. */
export class PluginStorageRefused extends Error {
  constructor(
    readonly code: 'STORAGE_FULL' | 'BAD_KEY' | 'BAD_VALUE',
    message: string
  ) {
    super(message)
  }
}

export const STORAGE_MAX_BYTES = 5 * 1024 * 1024
export const STORAGE_KEY_MAX = 128

export interface PluginStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
  /** The bytes of its values as JSON, `{}` being 2. */
  bytes(): Promise<number>
  clear(): Promise<void>
}

const stores = new Map<string, PluginStorage>()
/** Each store's in-memory copy, forgotten when its file is replaced or deleted under it (final review M4): a panel request
 *  that took the store before then reads the file again rather than writing its old copy over the new one. */
const forgetCopies = new Map<string, () => void>()

/** A plugin's lasting panel state (PE-B part 1): JSON values by key, at most STORAGE_MAX_BYTES in all, one store per
 *  folder, its writes in order and each one the whole file. */
export function pluginStorage(profileDir: string, folder: string): PluginStorage {
  const file = storageFile(profileDir, folder)
  let store = stores.get(file)
  if (store) return store
  let values: Record<string, unknown> | null = null
  forgetCopies.set(file, () => {
    values = null
  })
  const load = async (): Promise<Record<string, unknown>> => (values ??= (await readKind(file, 'values')) ?? {})
  const keyOf = (key: unknown): string => {
    if (typeof key !== 'string' || key.length === 0 || key.length > STORAGE_KEY_MAX)
      throw new PluginStorageRefused('BAD_KEY', `a storage key is text of 1 to ${STORAGE_KEY_MAX} characters`)
    return key
  }
  const size = (v: Record<string, unknown>): number => Buffer.byteLength(JSON.stringify(v))
  store = {
    // Its own keys only: `constructor` and `__proto__` are not values a panel stored
    get: (key) =>
      inOrder(file, async () => {
        const k = keyOf(key)
        const now = await load()
        return Object.hasOwn(now, k) ? now[k] : undefined
      }),
    set: (key, value) =>
      inOrder(file, async () => {
        const k = keyOf(key)
        const text = JSON.stringify(value)
        if (text === undefined) throw new PluginStorageRefused('BAD_VALUE', 'a stored value is JSON')
        const next = { ...(await load()), [k]: JSON.parse(text) as unknown }
        if (size(next) > STORAGE_MAX_BYTES) throw new PluginStorageRefused('STORAGE_FULL', `a plugin stores at most ${STORAGE_MAX_BYTES / 1024 / 1024} MiB`)
        await writeWhole(file, { version: VERSION, values: next })
        values = next
      }),
    delete: (key) =>
      inOrder(file, async () => {
        const k = keyOf(key)
        const now = await load()
        if (!Object.hasOwn(now, k)) return
        const next = { ...now }
        delete next[k]
        await writeWhole(file, { version: VERSION, values: next })
        values = next
      }),
    keys: () => inOrder(file, async () => Object.keys(await load()).sort()),
    bytes: () => inOrder(file, async () => size(await load())),
    clear: () =>
      inOrder(file, async () => {
        await fs.rm(file, { force: true })
        values = {}
      })
  }
  stores.set(file, store)
  return store
}

/** Deletes a plugin's settings file, its event cursor, its secrets, its panel secret bindings and its panel storage, for
 *  `plugins remove`. Nothing there is no error. */
/** The note a dev removal leaves beside the plugin's settings (PE-B part 3): its settings and secrets were kept for the
 *  next `plugins dev` of the same id. Beside the settings file and not in the registry, which lists installs: a plugin
 *  removed has no record left to carry it. */
export const keptNoteFile = (profileDir: string, folder: string): string => path.join(pluginsRoot(profileDir), 'settings', `${folder}.kept.json`)

/** The note beside what a removal kept (PE-D part 3): a dev removal's (PE-B part 3) or a person's, and the source the
 *  removed install came from, so only an install from the same source takes the data over. `path` is a dev note's folder;
 *  a note from before part 3 is `{ id, path, keptAt }` and reads as a dev note of that folder. */
export interface KeptNote {
  id: string
  keptAt: number
  by: 'remove' | 'dev'
  /** Absent when the note names none that reads: the data then goes to no install. */
  source?: PluginRecord['source']
  path?: string
}

export const writeKeptNote = (profileDir: string, folder: string, note: KeptNote): Promise<void> => writeWhole(keptNoteFile(profileDir, folder), note)

/** What a dev removal does to a plugin's data (the person's decision 3): its settings, secrets and panel secret bindings
 *  stay for the next dev, with a note saying so; its event cursor and panel storage go, since they belong to the install,
 *  as its origin grants (in its record) do. */
export async function keepPluginDataForDev(profileDir: string, folder: string, note: { id: string; path: string; keptAt: number }): Promise<void> {
  const storage = storageFile(profileDir, folder)
  stores.delete(storage)
  await fs.rm(cursorFile(profileDir, folder), { force: true })
  await fs.rm(agentCallsFile(profileDir, folder), { force: true })
  await inOrder(storage, async () => {
    await fs.rm(storage, { force: true })
    forgetCopies.get(storage)?.()
  })
  await writeKeptNote(profileDir, folder, { id: note.id, keptAt: note.keptAt, by: 'dev', path: note.path, source: { kind: 'folder', path: note.path } })
}

/** The note a removal left for `folder`, or null when there is none (or it does not read as one). */
export async function keptPluginData(profileDir: string, folder: string): Promise<KeptNote | null> {
  const text = await fs.readFile(keptNoteFile(profileDir, folder), 'utf8').catch(() => null)
  if (text === null) return null
  try {
    const v: unknown = JSON.parse(text)
    if (!isObject(v) || typeof v.id !== 'string' || typeof v.keptAt !== 'number') return null
    const by = v.by === 'remove' ? 'remove' : 'dev'
    const notePath = typeof v.path === 'string' ? v.path : undefined
    const source = isSource(v.source) ? v.source : by === 'dev' && notePath !== undefined && v.source === undefined ? { kind: 'folder' as const, path: notePath } : undefined
    return { id: v.id, keptAt: v.keptAt, by, ...(notePath !== undefined ? { path: notePath } : {}), ...(source ? { source } : {}) }
  } catch {
    return null
  }
}

/** Deletes the plugin's secrets (PE-D part 3, a removal): the store it had open goes first. */
export async function forgetSecrets(profileDir: string, folder: string, removeFolder?: (p: string) => Promise<void>): Promise<void> {
  const dir = secretsDir(profileDir, folder)
  opened.delete(dir)
  await (removeFolder ?? ((p: string) => fs.rm(p, { recursive: true, force: true, maxRetries: 3 })))(dir)
}

/** Deletes which origins each panel secret may go to, in that file's order. */
export const forgetPanelBindings = (profileDir: string, folder: string): Promise<void> => {
  const file = panelBindingsFile(profileDir, folder)
  return inOrder(file, () => fs.rm(file, { force: true }))
}

/** Forgets the note, leaving the data it spoke for where it is. */
export const forgetKeptNote = (profileDir: string, folder: string): Promise<void> => fs.rm(keptNoteFile(profileDir, folder), { force: true })

/** Where a plugin's data is backed up before a version change (PE-D part 2b): one folder per backup (pluginBackups.ts). */
export const backupsDir = (profileDir: string, folder: string): string => path.join(pluginsRoot(profileDir), 'backups', folder)

/** The data a backup holds (the person's decision 2, PE-D part 2b): the setting values, the panel storage and the panel
 *  secret bindings. Never the secrets, and never the event cursor, whose restore would deliver events again. */
export type BackedUp = 'settings' | 'storage' | 'panel'
const backedUpFile = (profileDir: string, folder: string, kind: BackedUp): string =>
  kind === 'settings' ? settingsFile(profileDir, folder) : kind === 'storage' ? storageFile(profileDir, folder) : panelBindingsFile(profileDir, folder)
/** The two a panel writes from the panel broker's queue, so each is read and written in that file's order. */
const ordered = <T>(profileDir: string, folder: string, kind: BackedUp, fn: () => Promise<T>): Promise<T> =>
  kind === 'settings' ? fn() : inOrder(backedUpFile(profileDir, folder, kind), fn)
const BACKED_UP: readonly BackedUp[] = ['settings', 'storage', 'panel']

/** Copies the plugin's backed up kinds that exist to `dest/<kind>.json`, and answers which. */
export async function copyPluginData(profileDir: string, folder: string, dest: string): Promise<BackedUp[]> {
  await fs.mkdir(dest, { recursive: true })
  const copied: BackedUp[] = []
  for (const kind of BACKED_UP) {
    const there = await ordered(profileDir, folder, kind, () =>
      fs.copyFile(backedUpFile(profileDir, folder, kind), path.join(dest, `${kind}.json`)).then(
        () => true,
        (e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') return false
          throw e
        }
      )
    )
    if (there) copied.push(kind)
  }
  return copied
}

/** Puts the kinds in `files` back from `src/<kind>.json`, each whole, and deletes the other kinds (that version had none).
 *  The panel storage's in-memory copy is dropped, so the next read is of the restored file. */
export async function restorePluginData(profileDir: string, folder: string, src: string, files: readonly BackedUp[]): Promise<void> {
  for (const kind of BACKED_UP) {
    const file = backedUpFile(profileDir, folder, kind)
    await ordered(profileDir, folder, kind, async () => {
      try {
        if (!files.includes(kind)) return await fs.rm(file, { force: true })
        // A restore never lets a panel secret go to more origins than it may go to now: each secret keeps the origins both
        // the backup and today name, and one today does not bind is left unbound
        if (kind === 'panel') {
          const then = (await readKind(path.join(src, 'panel.json'), 'secrets')) ?? {}
          const now = await readPanelBindings(profileDir, folder)
          const narrowed: PanelBindings = {}
          for (const [name, b] of Object.entries(then)) {
            const origins = isObject(b) && Array.isArray(b.origins) ? b.origins.filter((o): o is string => typeof o === 'string' && (now[name]?.origins ?? []).includes(o)) : []
            if (origins.length > 0) narrowed[name] = { origins }
          }
          return await writeWhole(file, { version: VERSION, secrets: narrowed })
        }
        await fs.mkdir(path.dirname(file), { recursive: true })
        const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
        await fs.copyFile(path.join(src, `${kind}.json`), tmp)
        try {
          await moveRetrying(tmp, file)
        } catch (e) {
          await fs.rm(tmp, { force: true })
          throw e
        }
      } finally {
        if (kind === 'storage') forgetCopies.get(file)?.()
      }
    })
  }
}

export async function forgetPluginData(profileDir: string, folder: string): Promise<void> {
  opened.delete(secretsDir(profileDir, folder))
  const bindings = panelBindingsFile(profileDir, folder)
  const storage = storageFile(profileDir, folder)
  stores.delete(storage)
  // Every step is tried, the secrets first, so one that fails leaves no secret behind it (PE-D part 3 final review I3)
  const failed: string[] = []
  const step = (work: () => Promise<unknown>): Promise<void> =>
    work().then(
      () => {},
      (e: unknown) => void failed.push(e instanceof Error ? e.message : String(e))
    )
  await step(() => fs.rm(secretsDir(profileDir, folder), { recursive: true, force: true, maxRetries: 3 }))
  await step(() => fs.rm(settingsFile(profileDir, folder), { force: true }))
  await step(() => fs.rm(cursorFile(profileDir, folder), { force: true }))
  await step(() => fs.rm(agentCallsFile(profileDir, folder), { force: true }))
  await step(() => inOrder(bindings, () => fs.rm(bindings, { force: true })))
  await step(() =>
    inOrder(storage, async () => {
      await fs.rm(storage, { force: true })
      forgetCopies.get(storage)?.()
    })
  )
  // Its backups are its data too (PE-D part 2b)
  await step(() => fs.rm(backupsDir(profileDir, folder), { recursive: true, force: true, maxRetries: 3 }))
  if (failed.length > 0) throw new Error(failed.join('; '))
  // A note that kept them goes last, once what it kept is gone: a failure above leaves it to say so again
  await fs.rm(keptNoteFile(profileDir, folder), { force: true })
}

/** Whether `file` (a settings or storage file) reads as one: a file that is there and does not read is never taken for
 *  empty (PE-D part 3 final review I5). */
export const storeReads = async (file: string): Promise<boolean> => (await readKind(file, 'values')) !== null
