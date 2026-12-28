// The Git panel's writes against real git on temp repositories (design §7): files, picked lines and commits, with a
// name git quotes, an unborn branch, a person's config that changes diff and apply output, someone else's index.lock, a
// missing identity and a refusing hook.
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { git } from '../worktrees/git'
import { gitSync, makeRepo, tempDir } from '../worktrees/testRepo'
import { readDiff } from './reads'
import { applyLines, commit, discard, stage, unstage } from './writes'

/** Windows cannot hold a double quote in a file name; elsewhere the name git C-quotes. */
const QNAME = process.platform === 'win32' ? "한글 파일 'q'.txt" : '한글 파일 "q".txt'
const TEN = '1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n'

const write = (repo: string, rel: string, text: string): Promise<void> => fs.writeFile(path.join(repo, rel), text)
const read = (repo: string, rel: string): Promise<string> => fs.readFile(path.join(repo, rel), 'utf8')
/** A file as the index holds it, byte for byte (gitSync trims). */
const indexed = async (repo: string, rel: string): Promise<string> => (await git(['show', `:${rel}`], { cwd: repo, trim: false })).stdout
/** Status lines untrimmed (gitSync trims, which eats the first line's leading space). */
const porcelain = async (repo: string): Promise<string[]> =>
  (await git(['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: repo, trim: false })).stdout
    .split('\0')
    .filter((s) => s !== '')
const commitAll = (repo: string, msg: string): void => {
  gitSync(repo, ['add', '-A'])
  gitSync(repo, ['commit', '-q', '-m', msg])
}
/** A repository with one commit and line endings left as written (this machine's git may have core.autocrlf=true). */
async function repo(): Promise<string> {
  const r = await makeRepo('astera-gpw-')
  gitSync(r, ['config', 'core.autocrlf', 'false'])
  return r
}
async function unborn(): Promise<string> {
  const r = await tempDir('astera-gpw-unborn-')
  gitSync(r, ['init', '-q', '-b', 'main'])
  gitSync(r, ['config', 'user.email', 't@t.com'])
  gitSync(r, ['config', 'user.name', 'Test User'])
  gitSync(r, ['config', 'core.autocrlf', 'false'])
  return r
}
const rowOf = (diff: string, text: string): number => {
  const i = diff.split('\n').indexOf(text)
  expect(i, `row ${text}`).toBeGreaterThan(-1)
  return i
}
/** TEN with A after 1 and B after 9: two hunks. */
async function twoInserts(): Promise<string> {
  const r = await repo()
  await write(r, 'a.txt', TEN)
  commitAll(r, 'ten')
  await write(r, 'a.txt', '1\nA\n2\n3\n4\n5\n6\n7\n8\n9\nB\n10\n')
  return r
}

describe('Git panel writes', { timeout: 60_000 }, () => {
  it(`stages and unstages a file named ${QNAME}`, async () => {
    const r = await repo()
    await write(r, QNAME, 'q\n')
    expect(await stage(r, [QNAME])).toEqual({ ok: true })
    expect(await porcelain(r)).toEqual([`A  ${QNAME}`])
    expect(await unstage(r, [QNAME])).toEqual({ ok: true })
    expect(await porcelain(r)).toEqual([`?? ${QNAME}`])
  })

  it('stage all takes untracked files and deletions, and unstage all puts them back', async () => {
    const r = await repo()
    await fs.rm(path.join(r, 'f.txt'))
    await write(r, 'new.txt', 'n\n')
    expect(await stage(r, 'all')).toEqual({ ok: true })
    expect((await porcelain(r)).sort()).toEqual(['A  new.txt', 'D  f.txt'])
    expect(await unstage(r, 'all')).toEqual({ ok: true })
    expect((await porcelain(r)).sort()).toEqual([' D f.txt', '?? new.txt'])
  })

  it('unstages on an unborn branch', async () => {
    const r = await unborn()
    await write(r, 'a.txt', 'a\n')
    await write(r, 'b.txt', 'b\n')
    gitSync(r, ['add', '-A'])
    expect(await unstage(r, ['a.txt'])).toEqual({ ok: true })
    expect((await porcelain(r)).sort()).toEqual(['?? a.txt', 'A  b.txt'])
    expect(await unstage(r, 'all')).toEqual({ ok: true })
    expect((await porcelain(r)).sort()).toEqual(['?? a.txt', '?? b.txt'])
  })

  it('discard restores a tracked file and sends an untracked file to trash', async () => {
    const r = await repo()
    await write(r, 'f.txt', 'changed')
    await write(r, 'u.txt', 'u\n')
    const trashed: string[] = []
    expect(await discard(r, ['f.txt', 'u.txt'], async (p) => void trashed.push(p))).toEqual({ ok: true })
    expect(await read(r, 'f.txt')).toBe('x')
    expect(trashed).toEqual([path.join(r, 'u.txt')])
    expect(await read(r, 'u.txt')).toBe('u\n')
  })

  it('discard skips a path that has no working change', async () => {
    const r = await repo()
    await write(r, 'f.txt', 'staged')
    gitSync(r, ['add', 'f.txt'])
    const trashed: string[] = []
    expect(await discard(r, ['f.txt'], async (p) => void trashed.push(p))).toEqual({ ok: true })
    expect(await read(r, 'f.txt')).toBe('staged')
    expect(await indexed(r, 'f.txt')).toBe('staged')
    expect(trashed).toEqual([])
  })

  it('discard says failed when the trash refuses', async () => {
    const r = await repo()
    await write(r, 'u.txt', 'u\n')
    const reply = await discard(r, ['u.txt'], async () => {
      throw new Error('no trash here')
    })
    expect(reply).toEqual({ ok: false, reason: 'failed', output: 'no trash here' })
  })

  it('applyLines stages one picked line', async () => {
    const r = await twoInserts()
    const shown = (await readDiff({ root: r, side: 'working', path: 'a.txt' }))!.diff
    expect(await applyLines(r, { path: 'a.txt', side: 'working', shown, rows: [rowOf(shown, '+A')], action: 'stage' })).toEqual({ ok: true })
    expect(await indexed(r, 'a.txt')).toBe('1\nA\n2\n3\n4\n5\n6\n7\n8\n9\n10\n')
    expect(await read(r, 'a.txt')).toBe('1\nA\n2\n3\n4\n5\n6\n7\n8\n9\nB\n10\n')
  })

  it('applyLines unstages one picked line', async () => {
    const r = await twoInserts()
    gitSync(r, ['add', 'a.txt'])
    const shown = (await readDiff({ root: r, side: 'staged', path: 'a.txt' }))!.diff
    expect(await applyLines(r, { path: 'a.txt', side: 'staged', shown, rows: [rowOf(shown, '+A')], action: 'unstage' })).toEqual({ ok: true })
    expect(await indexed(r, 'a.txt')).toBe('1\n2\n3\n4\n5\n6\n7\n8\n9\nB\n10\n')
  })

  it('applyLines discards one picked line', async () => {
    const r = await twoInserts()
    const shown = (await readDiff({ root: r, side: 'working', path: 'a.txt' }))!.diff
    expect(await applyLines(r, { path: 'a.txt', side: 'working', shown, rows: [rowOf(shown, '+B')], action: 'discard' })).toEqual({ ok: true })
    expect(await read(r, 'a.txt')).toBe('1\nA\n2\n3\n4\n5\n6\n7\n8\n9\n10\n')
    expect(await indexed(r, 'a.txt')).toBe(TEN)
  })

  it('applyLines answers stale and changes nothing when the shown diff differs', async () => {
    const r = await twoInserts()
    const shown = (await readDiff({ root: r, side: 'working', path: 'a.txt' }))!.diff
    await write(r, 'a.txt', '1\nA\n2\n3\n4\n5\n6\n7\n8\n9\nB\n10\nC\n')
    const reply = await applyLines(r, { path: 'a.txt', side: 'working', shown, rows: [rowOf(shown, '+A')], action: 'stage' })
    expect(reply).toMatchObject({ ok: false, reason: 'stale' })
    expect(await indexed(r, 'a.txt')).toBe(TEN)
  })

  it('applyLines refuses an action that does not match the side', async () => {
    const r = await twoInserts()
    const shown = (await readDiff({ root: r, side: 'working', path: 'a.txt' }))!.diff
    const reply = await applyLines(r, { path: 'a.txt', side: 'working', shown, rows: [rowOf(shown, '+A')], action: 'unstage' })
    expect(reply).toMatchObject({ ok: false, reason: 'failed' })
    expect(await indexed(r, 'a.txt')).toBe(TEN)
  })

  it('applyLines works with diff.noprefix, diff.context=0, core.autocrlf=true and apply.whitespace=error set', async () => {
    const r = await repo()
    gitSync(r, ['config', 'core.autocrlf', 'true'])
    await write(r, 'c.txt', 'a\r\nb\r\nc\r\n')
    commitAll(r, 'crlf')
    for (const [k, v] of [['diff.noprefix', 'true'], ['diff.context', '0'], ['apply.whitespace', 'error'], ['diff.mnemonicPrefix', 'true']]) {
      gitSync(r, ['config', k, v])
    }
    await write(r, 'c.txt', 'a\r\nB\r\nc\r\nnew  \r\n')
    let shown = (await readDiff({ root: r, side: 'working', path: 'c.txt' }))!.diff
    expect(await applyLines(r, { path: 'c.txt', side: 'working', shown, rows: [rowOf(shown, '+new  ')], action: 'stage' })).toEqual({ ok: true })
    expect(await indexed(r, 'c.txt')).toBe('a\nb\nc\nnew  \n')
    shown = (await readDiff({ root: r, side: 'working', path: 'c.txt' }))!.diff
    expect(
      await applyLines(r, { path: 'c.txt', side: 'working', shown, rows: [rowOf(shown, '-b'), rowOf(shown, '+B')], action: 'discard' }),
    ).toEqual({ ok: true })
    expect(await read(r, 'c.txt')).toBe('a\r\nb\r\nc\r\nnew  \r\n')
  })

  it('applyLines keeps a file without a final newline exact', async () => {
    const r = await repo()
    await write(r, 'n.txt', '1\n2\n3')
    commitAll(r, 'no newline')
    await write(r, 'n.txt', '1\nX\n2\n3\nY')
    const shown = (await readDiff({ root: r, side: 'working', path: 'n.txt' }))!.diff
    expect(await applyLines(r, { path: 'n.txt', side: 'working', shown, rows: [rowOf(shown, '+X')], action: 'stage' })).toEqual({ ok: true })
    expect(await indexed(r, 'n.txt')).toBe('1\nX\n2\n3')
  })

  it('commit takes a multi-line Korean message as written, # lines included', async () => {
    const r = await repo()
    await write(r, 'f.txt', 'y')
    gitSync(r, ['add', 'f.txt'])
    const message = '제목 한 줄\n\n본문 첫 줄\n# 이것도 메시지입니다\n'
    expect(await commit(r, { message, amend: false })).toEqual({ ok: true })
    const body = (await git(['-c', 'i18n.logOutputEncoding=UTF-8', 'log', '-1', '--format=%B'], { cwd: r, trim: false })).stdout
    expect(body.replace(/\n+$/, '')).toBe(message.replace(/\n+$/, ''))
  })

  it("amend replaces the last commit's message", async () => {
    const r = await repo()
    expect(await commit(r, { message: '고친 메시지', amend: true })).toEqual({ ok: true })
    expect(gitSync(r, ['log', '-1', '--format=%s'])).toBe('고친 메시지')
    expect(gitSync(r, ['rev-list', '--count', 'HEAD'])).toBe('1')
  })

  it('commit makes the root commit on an unborn branch', async () => {
    const r = await unborn()
    await write(r, 'a.txt', 'a\n')
    gitSync(r, ['add', '-A'])
    expect(await commit(r, { message: 'first', amend: false })).toEqual({ ok: true })
    expect(gitSync(r, ['rev-list', '--count', 'HEAD'])).toBe('1')
  })

  it('commit without an identity answers identity', async () => {
    const r = await repo()
    gitSync(r, ['config', '--unset', 'user.name'])
    gitSync(r, ['config', '--unset', 'user.email'])
    gitSync(r, ['config', 'user.useConfigOnly', 'true'])
    await write(r, 'f.txt', 'y')
    gitSync(r, ['add', 'f.txt'])
    const empty = path.join(await tempDir('astera-gpw-cfg-'), 'gitconfig')
    await write(path.dirname(empty), 'gitconfig', '')
    const run: typeof git = (args, o) => git(args, { ...o, env: { GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1' } })
    expect(await commit(r, { message: 'm', amend: false }, run)).toMatchObject({ ok: false, reason: 'identity' })
  })

  it('a write meeting index.lock answers locked and leaves the lock', async () => {
    const r = await repo()
    await write(r, 'f.txt', 'y')
    const lock = path.join(r, '.git', 'index.lock')
    await fs.writeFile(lock, '')
    expect(await stage(r, ['f.txt'])).toMatchObject({ ok: false, reason: 'locked' })
    expect(await fs.stat(lock).then(() => true)).toBe(true)
    await fs.rm(lock)
  })

  it("a failing pre-commit hook answers failed with the hook's output", async () => {
    const r = await repo()
    const hook = path.join(r, '.git', 'hooks', 'pre-commit')
    await fs.mkdir(path.dirname(hook), { recursive: true })
    await fs.writeFile(hook, '#!/bin/sh\necho "hook said no"\nexit 1\n')
    await fs.chmod(hook, 0o755)
    await write(r, 'f.txt', 'y')
    gitSync(r, ['add', 'f.txt'])
    const reply = await commit(r, { message: 'm', amend: false })
    expect(reply).toMatchObject({ ok: false, reason: 'failed' })
    if (!reply.ok) expect(reply.output).toContain('hook said no')
  })

  it('applyLines stages a line that is not UTF-8 (CP949) byte for byte', async () => {
    const r = await repo()
    await write(r, 'k.txt', TEN)
    commitAll(r, 'ten')
    await fs.writeFile(path.join(r, 'k.txt'), Buffer.concat([Buffer.from('1\n'), HAN, Buffer.from('\n2\n3\n4\n5\n6\n7\n8\n9\nB\n10\n')]))
    const shown = (await readDiff({ root: r, side: 'working', path: 'k.txt' }))!.diff
    const row = shown.split('\n').findIndex((l) => l.startsWith('+') && l.includes('�'))
    expect(await applyLines(r, { path: 'k.txt', side: 'working', shown, rows: [row], action: 'stage' })).toEqual({ ok: true })
    expect(rawIndexed(r, 'k.txt').equals(Buffer.concat([Buffer.from('1\n'), HAN, Buffer.from('\n2\n3\n4\n5\n6\n7\n8\n9\n10\n')]))).toBe(true)
  })

  it('applyLines discards back to a line that is not UTF-8 (CP949) byte for byte', async () => {
    const r = await repo()
    const base = Buffer.concat([Buffer.from('1\n'), HAN, Buffer.from('\n2\n3\n4\n5\n6\n7\n8\n9\n10\n')])
    await fs.writeFile(path.join(r, 'k.txt'), base)
    commitAll(r, 'ten')
    await write(r, 'k.txt', '1\nX\n2\n3\n4\n5\n6\n7\n8\n9\nB\n10\n')
    const shown = (await readDiff({ root: r, side: 'working', path: 'k.txt' }))!.diff
    const rows = [shown.split('\n').findIndex((l) => l.startsWith('-') && l.includes('�')), rowOf(shown, '+X')]
    expect(await applyLines(r, { path: 'k.txt', side: 'working', shown, rows, action: 'discard' })).toEqual({ ok: true })
    const now = await fs.readFile(path.join(r, 'k.txt'))
    expect(now.equals(Buffer.concat([Buffer.from('1\n'), HAN, Buffer.from('\n2\n3\n4\n5\n6\n7\n8\n9\nB\n10\n')]))).toBe(true)
  })

  it('stage all and unstage all leave a conflicted file conflicted', async () => {
    const r = await conflicted()
    await write(r, 'other.txt', 'o\n')
    expect(await stage(r, 'all')).toEqual({ ok: true })
    expect((await porcelain(r)).sort()).toEqual(['A  other.txt', 'UU c.txt'])
    expect(await unstage(r, 'all')).toEqual({ ok: true })
    expect((await porcelain(r)).sort()).toEqual(['?? other.txt', 'UU c.txt'])
  })

  it('stages and unstages a list longer than a command line holds', async () => {
    const r = await repo()
    const names = Array.from({ length: 1200 }, (_, i) => `a-file-with-a-rather-long-name-number-${String(i).padStart(4, '0')}.txt`)
    for (const n of names) await write(r, n, 'n\n')
    expect(await stage(r, names)).toEqual({ ok: true })
    expect((await porcelain(r)).length).toBe(1200)
    expect((await porcelain(r)).every((l) => l.startsWith('A  '))).toBe(true)
    expect(await unstage(r, names)).toEqual({ ok: true })
    expect((await porcelain(r)).every((l) => l.startsWith('?? '))).toBe(true)
  })

  it('discard sends an intent-to-add file to the trash and takes it off the index', async () => {
    const r = await repo()
    await write(r, 'n.txt', 'new\n')
    gitSync(r, ['add', '-N', 'n.txt'])
    const trash = await trashBin()
    expect(await discard(r, ['n.txt'], trash.put)).toEqual({ ok: true })
    expect(trash.got).toEqual([{ path: path.join(r, 'n.txt'), text: 'new\n' }])
    expect(await porcelain(r)).toEqual([])
  })

  it('discard of an intent-to-add rename trashes the new name and brings back the old one', async () => {
    const r = await repo()
    await fs.rename(path.join(r, 'f.txt'), path.join(r, 'g.txt'))
    gitSync(r, ['add', '-N', 'g.txt'])
    const trash = await trashBin()
    expect(await discard(r, ['g.txt'], trash.put)).toEqual({ ok: true })
    expect(trash.got).toEqual([{ path: path.join(r, 'g.txt'), text: 'x' }])
    expect(await read(r, 'f.txt')).toBe('x')
    expect(await porcelain(r)).toEqual([])
  })

  it('says locked when git speaks another language', async () => {
    const r = await repo()
    await write(r, 'f.txt', 'y')
    const lock = path.join(r, '.git', 'index.lock')
    await fs.writeFile(lock, '')
    expect(await stage(r, ['f.txt'], inKorean)).toMatchObject({ ok: false, reason: 'locked' })
    expect(await fs.stat(lock).then(() => true)).toBe(true)
    await fs.rm(lock)
  })

  it('says identity when git speaks another language', async () => {
    const r = await repo()
    gitSync(r, ['config', '--unset', 'user.name'])
    gitSync(r, ['config', '--unset', 'user.email'])
    gitSync(r, ['config', 'user.useConfigOnly', 'true'])
    await write(r, 'f.txt', 'y')
    gitSync(r, ['add', 'f.txt'])
    const empty = path.join(await tempDir('astera-gpw-cfg-'), 'gitconfig')
    await write(path.dirname(empty), 'gitconfig', '')
    const run: typeof git = (args, o) => inKorean(args, { ...o, env: { GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1' } })
    expect(await commit(r, { message: 'm', amend: false }, run)).toMatchObject({ ok: false, reason: 'identity' })
  })

  it("a hook's refusal in another language stays failed", async () => {
    const r = await repo()
    const hook = path.join(r, '.git', 'hooks', 'pre-commit')
    await fs.mkdir(path.dirname(hook), { recursive: true })
    await fs.writeFile(hook, '#!/bin/sh\nexit 1\n')
    await fs.chmod(hook, 0o755)
    await write(r, 'f.txt', 'y')
    gitSync(r, ['add', 'f.txt'])
    expect(await commit(r, { message: 'm', amend: false }, inKorean)).toMatchObject({ ok: false, reason: 'failed' })
  })
})

/** "한글" in CP949: bytes that are not UTF-8. */
const HAN = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb])
/** A file as the index holds it, as raw bytes. */
const rawIndexed = (repo: string, rel: string): Buffer => execFileSync('git', ['show', `:${rel}`], { cwd: repo })
/** git, with every failed write's words replaced by Korean ones, as a git that speaks the person's language answers. */
const inKorean: typeof git = async (args, o) => {
  const r = await git(args, o)
  const command = args.find((a) => ['add', 'commit', 'restore', 'apply', 'rm'].includes(a))
  return !r.ok && command !== undefined ? { ...r, stderr: '치명적: 요청을 처리할 수 없습니다', stdout: '' } : r
}
/** A trash that moves the file away and keeps what it held. */
async function trashBin(): Promise<{ got: { path: string; text: string }[]; put: (abs: string) => Promise<void> }> {
  const bin = await tempDir('astera-gpw-trash-')
  const got: { path: string; text: string }[] = []
  return {
    got,
    put: async (abs) => {
      got.push({ path: abs, text: await fs.readFile(abs, 'utf8') })
      await fs.rename(abs, path.join(bin, String(got.length)))
    },
  }
}
/** A repository in the middle of a merge that stopped on c.txt. */
async function conflicted(): Promise<string> {
  const r = await repo()
  await write(r, 'c.txt', 'base\n')
  commitAll(r, 'base')
  gitSync(r, ['checkout', '-q', '-b', 'side'])
  await write(r, 'c.txt', 'side\n')
  commitAll(r, 'side')
  gitSync(r, ['checkout', '-q', 'main'])
  await write(r, 'c.txt', 'main\n')
  commitAll(r, 'main')
  try {
    gitSync(r, ['merge', '-q', 'side'])
  } catch {
    // the conflict is the point
  }
  expect(await porcelain(r)).toEqual(['UU c.txt'])
  return r
}

// Server Git writes (R2b Part 2): the server's Host keeps a copy of each changed tracked file and each file to trash
// before anything is written, in the project's deleted-items store. The app's own panel passes no keep and discards as before.
describe('discard keeps a copy when asked', { timeout: 60_000 }, () => {
  async function changed(): Promise<string> {
    const r = await repo()
    await write(r, 'a.txt', 'a\n')
    await write(r, 'gone.txt', 'g\n')
    commitAll(r, 'two')
    await write(r, 'a.txt', 'new')
    await fs.rm(path.join(r, 'gone.txt'))
    await write(r, 'u.txt', 'u\n')
    return r
  }

  it('calls keep with each changed tracked file and each file to trash before writing anything', async () => {
    const r = await changed()
    const kept: Array<[string, string]> = []
    const trashed: string[] = []
    const keep = async (abs: string): Promise<void> => void kept.push([abs, await fs.readFile(abs, 'utf8')])
    expect(await discard(r, ['a.txt', 'gone.txt', 'u.txt'], async (p) => void trashed.push(p), git, keep)).toEqual({ ok: true })
    expect(kept).toEqual([[path.join(r, 'a.txt'), 'new'], [path.join(r, 'u.txt'), 'u\n']])
    expect(trashed).toEqual([path.join(r, 'u.txt')])
    expect(await read(r, 'a.txt')).toBe('a\n')
    expect(await read(r, 'gone.txt')).toBe('g\n')
  })

  it('restores nothing when keep throws', async () => {
    const r = await changed()
    const trashed: string[] = []
    const keep = async (): Promise<void> => {
      throw new Error('no room')
    }
    expect(await discard(r, ['a.txt', 'u.txt'], async (p) => void trashed.push(p), git, keep)).toEqual({ ok: false, reason: 'failed', output: 'no room' })
    expect(await read(r, 'a.txt')).toBe('new')
    expect(trashed).toEqual([])
  })

  it('without keep discards as before', async () => {
    const r = await changed()
    expect(await discard(r, ['a.txt'], async () => {})).toEqual({ ok: true })
    expect(await read(r, 'a.txt')).toBe('a\n')
  })
})
