// The Host's server Git (server terminal and Git writes design, Part 2) against real git in temp folders: a project at
// its repository's top and one below it, paths as written, discards kept in the deleted-items store first, the commit,
// pull and push refusals, a local bare remote, and one write at a time per repository.
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { addOrigin, gitSync, makeRepo, tempDir } from '../core/worktrees/testRepo'
import type { GitResult } from '../core/worktrees/git'
import type { ServerGitStatus } from '../core/remote/serverGit'
import { createServerGit } from './serverGit'

const write = async (repo: string, rel: string, text: string | Buffer): Promise<void> => {
  await fs.mkdir(path.dirname(path.join(repo, rel)), { recursive: true })
  await fs.writeFile(path.join(repo, rel), text)
}
const read = (repo: string, rel: string): Promise<string> => fs.readFile(path.join(repo, rel), 'utf8')
const exists = (repo: string, rel: string): Promise<boolean> => fs.lstat(path.join(repo, rel)).then(() => true, () => false)
const commitAll = (repo: string, msg: string): void => {
  gitSync(repo, ['add', '-A'])
  gitSync(repo, ['commit', '-q', '-m', msg])
}
/** Staged paths, untrimmed, one per entry. */
const staged = (repo: string): string[] => gitSync(repo, ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only', '--no-renames']).split('\n').filter((l) => l !== '')

type Kept = { root: string; target: string; text: string | null }
/** The deleted-items store as the port sees it: each snapshot recorded with what the file held. */
function history(o: { failOn?: string } = {}): { kept: Kept[]; dropped: string[]; port: () => Promise<{ snapshot: (root: string, target: string, isDir: boolean) => Promise<{ id: string; originalPath: string; deletedAt: number; size: number; isDir: boolean } | null>; discard: (root: string, id: string) => Promise<void> }> } {
  const kept: Kept[] = []
  const dropped: string[] = []
  let n = 0
  const store = {
    snapshot: async (root: string, target: string, isDir: boolean) => {
      if (o.failOn !== undefined && path.basename(target) === o.failOn) throw new Error('EACCES: copy refused')
      kept.push({ root, target, text: isDir ? null : await fs.readFile(target, 'utf8') })
      return { id: `s${++n}`, originalPath: target, deletedAt: Date.now(), size: 0, isDir }
    },
    discard: async (_root: string, id: string) => void dropped.push(id),
  }
  return { kept, dropped, port: async () => store }
}

async function repo(): Promise<string> {
  const r = await makeRepo('astera-sg-')
  gitSync(r, ['config', 'core.autocrlf', 'false'])
  return r
}
const statusOf = async (root: string): Promise<ServerGitStatus> => {
  const r = await createServerGit({ history: history().port }).status(root)
  if (!('status' in r)) throw new Error(`no status: ${JSON.stringify(r)}`)
  return r.status
}

describe('server Git', { timeout: 90_000 }, () => {
  it("reads a top-level project's status with its operation and remotes", async () => {
    const r = await repo()
    await write(r, 'a.txt', 'a\n')
    commitAll(r, 'a')
    await addOrigin(r)
    await write(r, 'a.txt', 'changed\n')
    await write(r, 'b.txt', 'b\n')
    const s = await statusOf(r)
    expect(s.entries.map((e) => e.path)).toEqual(['a.txt', 'b.txt'])
    expect(s).toMatchObject({ subfolder: false, remotes: ['origin'], operation: null, outsideStaged: 0, outsideConflicts: 0 })
  })

  it("reads a subfolder project's own files, counting what is staged or conflicted outside", async () => {
    const r = await repo()
    await write(r, 'sub/x.txt', 'x\n')
    await write(r, 'top.txt', 't\n')
    commitAll(r, 'two')
    await write(r, 'sub/x.txt', 'x2\n')
    await write(r, 'top.txt', 't2\n')
    gitSync(r, ['add', 'top.txt'])
    const s = await statusOf(path.join(r, 'sub'))
    expect(s.entries.map((e) => e.path)).toEqual(['x.txt'])
    expect(s).toMatchObject({ subfolder: true, outsideStaged: 1, outsideConflicts: 0 })
  })

  it("stages and unstages the folder's files only", async () => {
    const r = await repo()
    await write(r, 'sub/x.txt', 'x\n')
    await write(r, 'top.txt', 't\n')
    commitAll(r, 'two')
    await write(r, 'sub/x.txt', 'x2\n')
    await write(r, 'sub/new.txt', 'n\n')
    await write(r, 'top.txt', 't2\n')
    const g = createServerGit({ history: history().port })
    const sub = path.join(r, 'sub')
    expect(await g.stage(sub, 'all')).toEqual({ ok: true })
    expect(staged(r).sort()).toEqual(['sub/new.txt', 'sub/x.txt'])
    expect(await g.unstage(sub, ['x.txt'])).toEqual({ ok: true })
    expect(staged(r)).toEqual(['sub/new.txt'])
    expect(await g.unstage(sub, 'all')).toEqual({ ok: true })
    expect(staged(r)).toEqual([])
  })

  it('writes names as written', async () => {
    const r = await repo()
    await write(r, 'p [1]/-n.txt', 'n\n')
    await write(r, 'p [1]/한글 파일.txt', 'k\n')
    await write(r, 'p [1]/old dir/a.txt', 'a\n')
    commitAll(r, 'names')
    const sub = path.join(r, 'p [1]')
    await write(r, 'p [1]/-n.txt', 'n2\n')
    await write(r, 'p [1]/한글 파일.txt', 'k2\n')
    gitSync(r, ['mv', 'p [1]/old dir', 'p [1]/new dir'])
    const g = createServerGit({ history: history().port })
    const s = await statusOf(sub)
    expect(s.entries.map((e) => [e.path, e.oldPath ?? null])).toEqual([
      ['-n.txt', null],
      ['new dir/a.txt', 'old dir/a.txt'],
      ['한글 파일.txt', null],
    ])
    expect(await g.stage(sub, ['-n.txt', '한글 파일.txt'])).toEqual({ ok: true })
    expect(staged(r).sort()).toEqual(['p [1]/-n.txt', 'p [1]/new dir/a.txt', 'p [1]/old dir/a.txt', 'p [1]/한글 파일.txt'])
    expect(await g.unstage(sub, ['-n.txt', '한글 파일.txt', 'new dir/a.txt', 'old dir/a.txt'])).toEqual({ ok: true })
    expect(staged(r)).toEqual([])
    expect(await g.discard(sub, ['-n.txt', '한글 파일.txt'])).toEqual({ ok: true })
    expect(await read(r, 'p [1]/-n.txt')).toBe('n\n')
    expect(await read(r, 'p [1]/한글 파일.txt')).toBe('k\n')
  })

  it('keeps a copy of each discarded change, then discards', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'a\n')
    commitAll(r, 'a')
    await write(r, 'a.txt', 'mine\n')
    await write(r, 'u.txt', 'untracked\n')
    const h = history()
    const g = createServerGit({ history: h.port })
    expect(await g.discard(r, ['a.txt', 'u.txt'])).toEqual({ ok: true })
    const real = await fs.realpath(r)
    expect(h.kept).toEqual([
      { root: real, target: path.join(real, 'a.txt'), text: 'mine\n' },
      { root: real, target: path.join(real, 'u.txt'), text: 'untracked\n' },
    ])
    expect(await read(r, 'a.txt')).toBe('a\n')
    expect(await exists(r, 'u.txt')).toBe(false)
  })

  it('refuses the whole discard when a file is too large to keep', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'a\n')
    commitAll(r, 'a')
    await write(r, 'a.txt', 'mine\n')
    await write(r, 'big.bin', Buffer.alloc(64, 1))
    const h = history()
    const g = createServerGit({ history: h.port, tooLargeBytes: 32 })
    expect(await g.discard(r, ['a.txt', 'big.bin'])).toEqual({ refused: 'too-large', path: 'big.bin' })
    expect(await read(r, 'a.txt')).toBe('mine\n')
    expect(await exists(r, 'big.bin')).toBe(true)
    expect(h.kept).toEqual([])
  })

  it('keeps the file when its copy cannot be made', async () => {
    const r = await repo()
    await write(r, 'u.txt', 'u\n')
    const g = createServerGit({ history: history({ failOn: 'u.txt' }).port })
    const reply = await g.discard(r, ['u.txt'])
    expect(reply).toMatchObject({ ok: false, reason: 'failed' })
    expect(await read(r, 'u.txt')).toBe('u\n')
  })

  it('refuses a commit while files outside the folder are staged', async () => {
    const r = await repo()
    await write(r, 'sub/x.txt', 'x\n')
    await write(r, 'top.txt', 't\n')
    commitAll(r, 'two')
    await write(r, 'top.txt', 't2\n')
    await write(r, 'sub/x.txt', 'x2\n')
    gitSync(r, ['add', '-A'])
    const before = gitSync(r, ['rev-parse', 'HEAD'])
    const g = createServerGit({ history: history().port })
    const sub = path.join(r, 'sub')
    expect(await g.commit(sub, { message: 'm', amend: false })).toEqual({ refused: 'staged-outside' })
    expect(await g.commit(sub, { message: 'm', amend: true })).toEqual({ refused: 'staged-outside' })
    expect(gitSync(r, ['rev-parse', 'HEAD'])).toBe(before)
  })

  it('commits during a merge with no conflict left, refuses during a rebase', async () => {
    const r = await repo()
    await write(r, 'c.txt', 'base\n')
    commitAll(r, 'base')
    const main = gitSync(r, ['symbolic-ref', '--short', 'HEAD'])
    gitSync(r, ['checkout', '-q', '-b', 'side'])
    await write(r, 'c.txt', 'side\n')
    commitAll(r, 'side')
    gitSync(r, ['checkout', '-q', main])
    await write(r, 'c.txt', 'main\n')
    commitAll(r, 'main')
    try {
      gitSync(r, ['merge', '-q', 'side'])
    } catch {
      // the conflict is the point
    }
    const g = createServerGit({ history: history().port })
    expect((await statusOf(r)).operation).toEqual({ kind: 'merge' })
    await write(r, 'c.txt', 'both\n')
    gitSync(r, ['add', 'c.txt'])
    expect(await g.commit(r, { message: 'merged', amend: false })).toEqual({ ok: true })
    expect(gitSync(r, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ')).toHaveLength(3)
    gitSync(r, ['checkout', '-q', 'side'])
    // A commit main lacks, on the line the merge settled: replaying it there stops
    await write(r, 'c.txt', 'side again\n')
    commitAll(r, 'side again')
    try {
      gitSync(r, ['rebase', '-q', main])
    } catch {
      // stopped on the conflict
    }
    expect((await statusOf(r)).operation?.kind).toBe('rebase')
    expect(await g.commit(r, { message: 'x', amend: false })).toEqual({ refused: 'operation' })
  })

  it('pulls the upstream and pushes to it, setting the upstream when there was one remote and none', async () => {
    const r = await repo()
    const bare = await addOrigin(r)
    gitSync(r, ['config', 'core.editor', 'false'])
    gitSync(r, ['checkout', '-q', '-b', 'feat'])
    await write(r, 'f.txt', 'f\n')
    commitAll(r, 'f')
    const g = createServerGit({ history: history().port })
    expect(await g.push(r)).toEqual({ ok: true })
    expect(gitSync(r, ['config', 'branch.feat.merge'])).toBe('refs/heads/feat')
    const other = await tempDir('astera-sg-o-')
    gitSync(other, ['clone', '-q', '-b', 'feat', bare, '.'])
    gitSync(other, ['config', 'user.email', 'o@t.com'])
    gitSync(other, ['config', 'user.name', 'Other'])
    await write(other, 'g.txt', 'g\n')
    commitAll(other, 'g')
    gitSync(other, ['push', '-q', 'origin', 'feat'])
    expect(await g.pull(r)).toEqual({ ok: true })
    expect(await read(r, 'g.txt')).toBe('g\n')
  })

  it('refuses pull in a subfolder project and push with no upstream among two remotes', async () => {
    const r = await repo()
    await write(r, 'sub/x.txt', 'x\n')
    commitAll(r, 'x')
    await addOrigin(r)
    gitSync(r, ['remote', 'add', 'second', 'https://127.0.0.1:9/none.git'])
    gitSync(r, ['checkout', '-q', '-b', 'lone'])
    const g = createServerGit({ history: history().port })
    expect(await g.pull(path.join(r, 'sub'))).toEqual({ refused: 'pull-subfolder' })
    expect(await g.push(r)).toEqual({ refused: 'no-upstream' })
    expect(await g.pull(r)).toEqual({ refused: 'no-upstream' })
    gitSync(r, ['checkout', '-q', '--detach'])
    expect(await g.push(r)).toEqual({ refused: 'detached' })
    expect(await g.pull(r)).toEqual({ refused: 'detached' })
  })

  it('fails at once without credentials', async () => {
    const r = await repo()
    gitSync(r, ['remote', 'add', 'origin', 'https://127.0.0.1:9/none.git'])
    const g = createServerGit({ history: history().port })
    const started = Date.now()
    const reply = await g.push(r)
    expect(reply).toMatchObject({ ok: false })
    expect(Date.now() - started).toBeLessThan(15_000)
  })

  it('answers no repository as files-changes does', async () => {
    const dir = await tempDir('astera-sg-none-')
    expect(await createServerGit({ history: history().port }).status(dir)).toEqual({ git: null, reason: 'not-a-repository' })
  })

  // Final review (Critical): `git diff -- <folder>` matches every file below it, so an agent naming `.config` read the
  // diff of `.config/gh/hosts.yml`, which the credential check on the path as given never saw
  it('answers a diff only for a path the folder lists as a change', async () => {
    const r = await repo()
    await write(r, '.config/gh/hosts.yml', 'token: old\n')
    commitAll(r, 'c')
    await write(r, '.config/gh/hosts.yml', 'token: new\n')
    const g = createServerGit({ history: history().port })
    expect(await g.diff(r, '.config', 'working', { credentials: false })).toEqual({ diff: '', truncated: false, binary: false })
    expect(await g.diff(r, '.config/gh', 'working')).toEqual({ diff: '', truncated: false, binary: false })
    const file = await g.diff(r, '.config/gh/hosts.yml', 'working')
    expect('diff' in file && file.diff).toContain('+token: new')
  })

  // Final review (Important): each file was held to the one-file limit, then every copy spent the store's budget for
  // the project, oldest first, so the fifth of five large files evicted the first one's copy
  it("refuses the whole discard when the copies together pass the store's budget", async () => {
    const r = await repo()
    await write(r, 'a.bin', Buffer.alloc(60, 1))
    await write(r, 'b.bin', Buffer.alloc(60, 2))
    const h = history()
    const g = createServerGit({ history: h.port, tooLargeBytes: 100, budgetBytes: 100 })
    expect(await g.discard(r, ['a.bin', 'b.bin'])).toEqual({ refused: 'too-large', path: '' })
    expect(h.kept).toEqual([])
    expect(await exists(r, 'a.bin')).toBe(true)
    expect(await g.discard(r, ['a.bin'])).toEqual({ ok: true })
  })

  // Final review (Minor): the tracked file was restored before the untracked file's copy failed, so part of the list was
  // discarded though the dialog's promise is that nothing goes when a copy cannot be kept
  it('discards nothing of a mixed list when one copy cannot be made, and takes back the copies it made', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'a\n')
    commitAll(r, 'a')
    await write(r, 'a.txt', 'mine\n')
    await write(r, 'u.txt', 'u\n')
    const h = history({ failOn: 'u.txt' })
    const g = createServerGit({ history: h.port })
    expect(await g.discard(r, ['a.txt', 'u.txt'])).toMatchObject({ ok: false, reason: 'failed' })
    expect(await read(r, 'a.txt')).toBe('mine\n')
    expect(await read(r, 'u.txt')).toBe('u\n')
    expect(h.dropped).toEqual(['s1'])
  })

  // Final review (Minor): discarding an intent-to-add rename restores its old name, which may lie outside the folder
  it("refuses to discard a rename whose old name lies outside the project's folder", async () => {
    const r = await repo()
    await write(r, 'o.txt', 'old name\n')
    commitAll(r, 'o')
    await fs.mkdir(path.join(r, 'sub'))
    await fs.rename(path.join(r, 'o.txt'), path.join(r, 'sub', 'o.txt'))
    gitSync(r, ['add', '-N', 'sub/o.txt'])
    const h = history()
    const g = createServerGit({ history: h.port })
    expect(await g.discard(path.join(r, 'sub'), ['o.txt'])).toEqual({ refused: 'discard-outside' })
    expect(await exists(r, 'o.txt')).toBe(false)
    expect(await read(r, 'sub/o.txt')).toBe('old name\n')
    expect(h.kept).toEqual([])
  })

  // Final review (declined to judge, ruled a fix): a folder swapped for a link after the status read took the copy and
  // the removal through the link, outside the project
  it('removes nothing through a link that took a folder\'s place after the status read', async () => {
    const r = await repo()
    await write(r, 'd/x.txt', 'inside\n')
    const away = await tempDir('astera-sg-away-')
    await write(away, 'x.txt', 'outside\n')
    let swapped = false
    const run = async (args: string[], o?: Parameters<typeof gitSync>[1] extends never ? never : { cwd?: string; env?: Record<string, string> }): Promise<GitResult> => {
      const { git: real } = await import('../core/worktrees/git')
      const res = await real(args, o as never)
      if (!swapped && args.includes('status') && !args.includes('--branch')) {
        swapped = true
        await fs.rm(path.join(r, 'd'), { recursive: true })
        await fs.symlink(away, path.join(r, 'd'), 'junction')
      }
      return res
    }
    const h = history()
    const g = createServerGit({ history: h.port, run })
    expect(await g.discard(r, ['d/x.txt'])).toMatchObject({ ok: false })
    expect(await read(away, 'x.txt')).toBe('outside\n')
    expect(h.kept).toEqual([])
  })

  // Final review (Minor): a branch whose upstream is another local branch (remote `.`) showed Pull on, which the Host
  // then refused as no upstream
  it('reads an upstream on this repository (remote .) as none', async () => {
    const r = await repo()
    gitSync(r, ['branch', 'other'])
    gitSync(r, ['config', 'branch.main.remote', '.'])
    gitSync(r, ['config', 'branch.main.merge', 'refs/heads/other'])
    expect((await statusOf(r)).upstream).toBeNull()
  })

  // Final review (declined to judge, ruled a fix): an askpass the Host inherited (a desktop's, an editor terminal's)
  // could ask on a screen nobody watches and hold the write queue
  it('runs git with no askpass, so a write without credentials cannot wait on a prompt', async () => {
    const envs: Array<Record<string, string> | undefined> = []
    const run = async (args: string[], o?: { env?: Record<string, string> }): Promise<GitResult> => {
      envs.push(o?.env)
      if (args.includes('--show-toplevel')) return { ok: true, stdout: 'C:/repo\n\n', stderr: '' }
      return { ok: true, stdout: '', stderr: '' }
    }
    await createServerGit({ history: history().port, run }).fetch('C:/repo')
    expect(envs.length).toBeGreaterThan(0)
    for (const e of envs) expect(e).toMatchObject({ GIT_ASKPASS: '', SSH_ASKPASS: '' })
  })

  // Remote short resources, final review (declined: git in another language): the app reads git's words for a full
  // disk and for missing credentials, and those words follow the remote's language. Only the language of messages is
  // set: the character set a hook's tools read stays the remote's own
  it('runs git with its messages untranslated, so a full disk reads the same on a remote in any language', async () => {
    const envs: Array<Record<string, string> | undefined> = []
    const run = async (args: string[], o?: { env?: Record<string, string> }): Promise<GitResult> => {
      envs.push(o?.env)
      if (args.includes('--show-toplevel')) return { ok: true, stdout: 'C:/repo\n\n', stderr: '' }
      return { ok: true, stdout: '', stderr: '' }
    }
    const port = createServerGit({ history: history().port, run })
    await port.fetch('C:/repo')
    await port.status('C:/repo')
    expect(envs.length).toBeGreaterThan(1)
    for (const e of envs) {
      expect(e).toMatchObject({ LANGUAGE: 'C', LC_MESSAGES: 'C' })
      expect(e).not.toHaveProperty('LC_ALL')
      expect(e).not.toHaveProperty('LANG')
    }
  })

  it('runs one write at a time per repository', async () => {
    const order: string[] = []
    const run = async (args: string[]): Promise<GitResult> => {
      if (args.includes('--show-toplevel')) return { ok: true, stdout: 'C:/repo\n\n', stderr: '' }
      if (args.includes('add')) {
        const p = args[args.length - 1]
        order.push(`start ${p}`)
        await new Promise((res) => setTimeout(res, 50))
        order.push(`end ${p}`)
      }
      return { ok: true, stdout: '', stderr: '' }
    }
    const g = createServerGit({ history: history().port, run })
    await Promise.all([g.stage('C:/repo', ['a']), g.stage('C:/repo', ['b'])])
    expect(order).toEqual(['start a', 'end a', 'start b', 'end b'])
  })
})
