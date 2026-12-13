import { promises as fs } from 'node:fs'
import path from 'node:path'
import { foldPathCase } from '../files/paths'
import { MODEL_PROFILE_ID } from '../modelProfiles/types'
import { EXTERNAL_AGENT_ID } from '../settings/externalReviewers'
import type { DefaultAgent } from '../types'

// Case is folded only where the filesystem ignores it (win32, darwin's default APFS) — foldPathCase.
// On linux /home/u/Proj and /home/u/proj are two projects with two settings.

function isValidMap(obj: unknown): obj is Record<string, string> {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return false
  for (const v of Object.values(obj)) {
    if (typeof v !== 'string') return false
  }
  return true
}

const AGENT_PREFIX = 'agent:'
const MODEL_PROFILE_PREFIX = 'modelProfile:'
const AGENT_VALUE = /^(terminal|chat):(ext_[0-9a-f]{8})$/

export class ProjectSettings {
  private map: Record<string, string> = {}

  constructor(
    private filePath: string,
    private platform: string = process.platform
  ) {}

  private key(projectPath: string): string {
    return foldPathCase(path.resolve(projectPath), this.platform)
  }

  async load(): Promise<{ recovered: boolean }> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8'))
      if (!isValidMap(parsed)) throw new Error('invalid schema')
      this.map = parsed
      return { recovered: false }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        this.map = {}
        return { recovered: false }
      }
      // Preserve the corrupt copy, then start from an empty map
      await fs.copyFile(this.filePath, this.filePath + '.bak').catch(() => {})
      this.map = {}
      return { recovered: true }
    }
  }

  /** Exact key only, on every platform.
   *
   *  **No fallback to the lower-cased key older builds wrote on linux** (they folded case everywhere).
   *  A lower-case key on disk cannot say whether an older build wrote it for `/home/u/Proj` or this
   *  build wrote it for a real `/home/u/proj`, and falling back to it hands one folder's setting to its
   *  sibling — clearing the sibling would then delete it. Telling the two apart took a record kept
   *  beside the file, which a hand-deleted file brings the leak back from.
   *
   *  The cost, accepted: on linux, after upgrading, a project whose path has upper case forgets its
   *  default account once — the account the New Session dialog preselects — until it is picked again.
   *  The old entry stays in the file untouched. Nothing changes on win32 or darwin, where the key is
   *  folded exactly as before. */
  getDefaultAccount(projectPath: string): string | null {
    return this.map[this.key(projectPath)] ?? null
  }

  async setDefaultAccount(projectPath: string, accountId: string | null): Promise<void> {
    const key = this.key(projectPath)
    if (accountId === null) delete this.map[key]
    else {
      this.map[key] = accountId
      // Starting by account replaces an agent default (R2).
      delete this.map[AGENT_PREFIX + key]
    }
    await this.save()
  }

  /** The folder's default agent. A string entry `agent:<folded path>` = `<kind>:<ext id>`: the file stays a
   *  flat string map an older build loads and writes back untouched, and the prefix is never a resolved
   *  path, so getDefaultAccount cannot read it. Anything that does not match reads as none. */
  getDefaultAgent(projectPath: string): DefaultAgent | null {
    const m = AGENT_VALUE.exec(this.map[AGENT_PREFIX + this.key(projectPath)] ?? '')
    return m ? { id: m[2], kind: m[1] as DefaultAgent['kind'] } : null
  }

  async setDefaultAgent(projectPath: string, v: DefaultAgent | null): Promise<void> {
    const key = AGENT_PREFIX + this.key(projectPath)
    if (v === null) delete this.map[key]
    else {
      const ok = !!v && (v.kind === 'terminal' || v.kind === 'chat') && typeof v.id === 'string' && EXTERNAL_AGENT_ID.test(v.id)
      if (!ok) return
      this.map[key] = `${v.kind}:${v.id}`
    }
    await this.save()
  }

  /** The folder's remembered model profile for an OpenCode start: a string entry `modelProfile:<folded path>` = the profile
   *  id, beside the agent entry and never in it, so the agent entry and its older readers are untouched. Anything that does
   *  not match an id reads as none. */
  getDefaultModelProfile(projectPath: string): string | null {
    const v = this.map[MODEL_PROFILE_PREFIX + this.key(projectPath)] ?? ''
    return MODEL_PROFILE_ID.test(v) ? v : null
  }

  async setDefaultModelProfile(projectPath: string, id: string | null): Promise<void> {
    const key = MODEL_PROFILE_PREFIX + this.key(projectPath)
    if (id === null) delete this.map[key]
    else {
      if (typeof id !== 'string' || !MODEL_PROFILE_ID.test(id)) return
      this.map[key] = id
    }
    await this.save()
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })
    await fs.writeFile(this.filePath, JSON.stringify(this.map, null, 2), 'utf8')
  }
}
