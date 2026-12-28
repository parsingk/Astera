import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { RunConfig } from '../core/run/config'
import { migrateRunConfigs } from '../core/run/migrate'
import { oneAtATime } from '../core/accounts/fileQueue'

/** A parsed file's map, each project's list read as load reads it; null for anything that is not a map. */
function mapOf(parsed: unknown): Record<string, RunConfig[]> | null {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const map: Record<string, RunConfig[]> = {}
  for (const [projectPath, list] of Object.entries(parsed)) map[projectPath] = migrateRunConfigs(list, { allowIncomplete: true })
  return map
}

/** Per-project user run config store. Key = project root path. Follows the RollConfigStore pattern.
 *
 *  **Not the file's only writer.** On a server, its Host writes one project's key for a paired computer while no app is
 *  attached there (server runs design §5.4), and an app can run on that server without being attached (a Host restart,
 *  a version mismatch). So a save reads the file again and replaces only its own project, and `refresh` takes the file
 *  again when it changed since this store last read or wrote it. With no other writer, both see exactly what the store
 *  already holds. */
export class RunConfigStore {
  private map: Record<string, RunConfig[]> = {}
  /** The file's mtime as of this store's last read or write, null when unknown (no file, or not read yet). */
  private seenMtime: number | null = null

  constructor(private filePath: string) {}

  async load(): Promise<{ recovered: boolean }> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.filePath, 'utf8'))
      // Only a file that isn't even a map counts as a schema violation. A hand-edited item is
      // migrateRunConfigs's problem — it drops just that item, not the whole store.
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('invalid schema')
      }
      const map: Record<string, RunConfig[]> = {}
      for (const [projectPath, list] of Object.entries(parsed)) {
        // allowIncomplete, deliberately the same call run.saveConfigs makes — the read and the write
        // have to agree. A configuration whose required field is empty is one this app legitimately
        // stores: ＋ saves a new configuration the moment the kind is picked, before its one required
        // field has been filled in (see migrateRunConfigs' own comment for why waiting lost it).
        // Reading strictly would mean writing a file we then refuse to load, and the loss would be
        // silent, because a dropped item takes only itself with it.
        // **This is not a hole in the hand-edit gate.** allowIncomplete relaxes exactly one half of
        // one check: a required field must still be a string, it may now be ''. Every other check —
        // id, name, env shape, cwd type, unknown type — still runs, so the malformed file that
        // motivated the strict read is rejected exactly as before. Running an incomplete
        // configuration is what run.start refuses, by name (missingRequiredFields).
        map[projectPath] = migrateRunConfigs(list, { allowIncomplete: true })
      }
      this.map = map
      await this.noteMtime()
      return { recovered: false }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        this.map = {}
        return { recovered: false }
      }
      await fs.copyFile(this.filePath, this.filePath + '.bak').catch(() => {})
      this.map = {}
      return { recovered: true }
    }
  }

  get(projectPath: string): RunConfig[] {
    return this.map[projectPath] ?? []
  }

  /** Takes the file again when its mtime moved since the last read or write. A file gone, unreadable or damaged keeps
   *  what the store holds: copying it aside is load's, at start. */
  refresh(): Promise<void> {
    return oneAtATime(this.filePath, () => this.refreshNow())
  }

  private async refreshNow(): Promise<void> {
    let mtime: number
    try {
      mtime = (await fs.stat(this.filePath)).mtimeMs
    } catch {
      return
    }
    if (mtime === this.seenMtime) return
    const fresh = await this.readMap()
    if (fresh) this.map = fresh
    this.seenMtime = mtime
  }

  /** Saves and refreshes are taken one at a time: each reads the file, waits, then puts its map in place, and two at
   *  once would each put back the map it read without the other's change. */
  save(projectPath: string, configs: RunConfig[]): Promise<void> {
    return oneAtATime(this.filePath, () => this.saveNow(projectPath, configs))
  }

  private async saveNow(projectPath: string, configs: RunConfig[]): Promise<void> {
    // Another writer's projects are kept: the file's map as it is now, when it is one, else what this store holds
    const map = { ...((await this.readMap()) ?? this.map), [projectPath]: configs }
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.${randomUUID()}.tmp`
    await fs.writeFile(tmp, JSON.stringify(map, null, 2), 'utf8')
    await fs.rename(tmp, this.filePath)
    this.map = map
    await this.noteMtime()
  }

  private async readMap(): Promise<Record<string, RunConfig[]> | null> {
    try {
      return mapOf(JSON.parse(await fs.readFile(this.filePath, 'utf8')))
    } catch {
      return null
    }
  }

  private async noteMtime(): Promise<void> {
    this.seenMtime = await fs.stat(this.filePath).then(
      (s) => s.mtimeMs,
      () => null
    )
  }
}
