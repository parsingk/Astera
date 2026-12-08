import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isSamePath } from '../../core/files/tree'

/** How many opened repositories the list keeps; past it the least recently used goes. */
export const OPENED_REPOS_MAX = 50

/** The repositories the person opened in the Git panel without a session (design §2), by work tree top, most recently
 *  used first. Only main's folder dialog adds to it; the renderer can choose from it and take entries off. Follows the
 *  KubeTargetStore pattern: a broken file starts empty with a .bak, writes go through a temp file and a rename. */
export class OpenedReposStore {
  private repos: string[] = []
  private writing: Promise<void> = Promise.resolve()

  constructor(
    private filePath: string,
    private samePath: (a: string, b: string) => boolean = isSamePath,
  ) {}

  async load(): Promise<{ recovered: boolean }> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.filePath, 'utf8'))
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid schema')
      const repos = (parsed as { repos?: unknown }).repos
      this.repos = Array.isArray(repos) ? repos.filter((r): r is string => typeof r === 'string' && r !== '') : []
      return { recovered: false }
    } catch (err) {
      this.repos = []
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { recovered: false }
      await fs.copyFile(this.filePath, this.filePath + '.bak').catch(() => {})
      return { recovered: true }
    }
  }

  list(): string[] {
    return [...this.repos]
  }

  has(root: string): boolean {
    return this.repos.some((r) => this.samePath(r, root))
  }

  async add(root: string): Promise<void> {
    this.repos = [root, ...this.repos.filter((r) => !this.samePath(r, root))].slice(0, OPENED_REPOS_MAX)
    await this.persist()
  }

  async touch(root: string): Promise<void> {
    const found = this.repos.find((r) => this.samePath(r, root))
    if (found === undefined) return
    this.repos = [found, ...this.repos.filter((r) => r !== found)]
    await this.persist()
  }

  async remove(root: string): Promise<void> {
    this.repos = this.repos.filter((r) => !this.samePath(r, root))
    await this.persist()
  }

  // Serialised so two quick calls cannot interleave their temp-file writes and renames.
  private persist(): Promise<void> {
    const run = this.writing.then(() => this.write())
    this.writing = run.catch(() => {})
    return run
  }

  private async write(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.${randomUUID()}.tmp`
    await fs.writeFile(tmp, JSON.stringify({ repos: this.repos }, null, 2), 'utf8')
    await fs.rename(tmp, this.filePath)
  }
}
