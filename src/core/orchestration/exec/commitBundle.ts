// Commits carried between this repository and a paired computer's clone of it, in a git bundle: only the ones the other side
// lacks (several-remotes design §10). The sender asks which of some hundred commits the other has, and the bundle is what it
// wants to send less those. The receiver checks the bytes, the head and the base before anything there builds on it.
//
// This module must stay importable by the Host: no electron, nothing from src/main.

import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import { BUNDLE_MAX, CANDIDATES_MAX, isObjectId } from '../../remote/placements'
import { git as realGit, gitVersionAtLeast, GIT_WRITE_TIMEOUT_MS, type GitResult } from '../../worktrees/git'

const IN_TURN = 64
const WALK_MAX = 20_000
const TIPS_MAX = 100
/** How much wider each step back along the history is than the one before: 92 steps reach past WALK_MAX. */
const WIDER = 1.09

/** `NO_COMMON_COMMIT`: the two share none, so it is not the same repository. `BUNDLE_TOO_BIG`: more than BUNDLE_MAX.
 *  `NO_ROOM`: this computer's disk does not take it beside what it keeps free. The other three: what arrived is not what was
 *  named, and nothing of it was kept. */
export type BundleRefusal = 'NO_COMMON_COMMIT' | 'BUNDLE_TOO_BIG' | 'NO_ROOM' | 'BUNDLE_DAMAGED' | 'HEAD_MISMATCH' | 'BASE_MISMATCH'
export class BundleRefused extends Error {
  constructor(readonly code: BundleRefusal, message: string) {
    super(message)
    this.name = 'BundleRefused'
  }
}

/** A commit this clone does not have is not to be fetched to answer whether it has it (a partial clone would). */
const NO_FETCH = { GIT_NO_LAZY_FETCH: '1' }

const said = (r: GitResult): string => (r.stderr || r.stdout).trim()
const lines = (text: string): string[] => text.split('\n').filter((l) => l !== '')

/** The commits of this repository to ask the other side about, newest first: the last 64 on `start`'s first-parent line,
 *  then ones ever further apart, then the newest remote-tracking tips, which a colleague's clone most likely has. */
export async function candidateCommits(root: string, start: string): Promise<string[]> {
  const walked = await realGit(['rev-list', '--first-parent', `--max-count=${WALK_MAX}`, start], { cwd: root })
  if (!walked.ok) throw new Error(`git could not list the commits before ${start}: ${said(walked)}`)
  const line = lines(walked.stdout)
  const out = new Set(line.slice(0, IN_TURN))
  const room = CANDIDATES_MAX - TIPS_MAX
  let step = 1
  for (let at = IN_TURN; at < line.length && out.size < room; at += Math.ceil(step)) {
    out.add(line[at])
    step *= WIDER
  }
  const tips = await realGit(['for-each-ref', '--sort=-committerdate', `--count=${TIPS_MAX}`, '--format=%(objectname)', 'refs/remotes'], { cwd: root })
  // None readable costs only a larger bundle
  for (const tip of tips.ok ? lines(tips.stdout) : []) out.add(tip)
  return [...out].slice(0, CANDIDATES_MAX)
}

/** Those of `commits` this repository has and some ref (or a folder's own head) reaches. One that is merely still in the
 *  object store does not count: it can be pruned before what is built on it arrives. Anything but a full id is left out. */
export async function reachableOf(root: string, commits: readonly string[]): Promise<string[]> {
  const asked = [...new Set(commits.filter(isObjectId))].slice(0, CANDIDATES_MAX)
  if (asked.length === 0) return []
  const has = await realGit(['rev-list', '--no-walk', '--ignore-missing', ...asked], { cwd: root, env: NO_FETCH })
  if (!has.ok) throw new Error(`git could not say which commits ${root} has: ${said(has)}`)
  const present = asked.filter((c) => lines(has.stdout).includes(c))
  if (present.length === 0) return []
  const apart = await realGit(['rev-list', '--no-walk', ...present, '--not', '--all'], { cwd: root, env: NO_FETCH })
  if (!apart.ok) throw new Error(`git could not say which commits ${root} keeps: ${said(apart)}`)
  const unreached = new Set(lines(apart.stdout))
  return present.filter((c) => !unreached.has(c))
}

export async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** How many commits `commit` has that none of `known` has. */
export async function countCommits(root: string, commit: string, known: readonly string[]): Promise<number> {
  const r = await realGit(['rev-list', '--count', commit, '--not', ...known], { cwd: root })
  if (!r.ok) throw new Error(`git could not count the commits: ${said(r)}`)
  return Number(r.stdout)
}

/** How often the file is looked at while git writes it. */
const LOOK_MS = 250

/** Writes `commit` less what `known` holds to `file`, and answers its digest, its size and how many commits it has; null, and no file, when `known` has
 *  the commit itself. A bundle names a ref, so one is made for as long as that takes.
 *
 *  `fits`: whether this disk takes that many more bytes. Git is stopped as soon as it does not, or once more than `max` is
 *  written: a repository with large files would fill the disk before its size were known. */
export async function makeBundle(a: {
  root: string
  commit: string
  known: readonly string[]
  file: string
  max?: number
  fits?(bytes: number): Promise<boolean>
}): Promise<{ sha256: string; bytes: number; commits: number } | null> {
  if (a.known.includes(a.commit)) return null
  if (a.known.length === 0) throw new BundleRefused('NO_COMMON_COMMIT', `no commit before ${a.commit} is on the other side`)
  const ref = `refs/astera/bundle/${randomBytes(8).toString('hex')}`
  const held = await realGit(['update-ref', ref, a.commit], { cwd: a.root })
  if (!held.ok) throw new Error(`git could not name ${a.commit}: ${said(held)}`)
  const max = a.max ?? BUNDLE_MAX
  // Git writes it beside its name until it is whole
  const lock = `${a.file}.lock`
  const wrong = async (size: number): Promise<BundleRefused | null> => {
    if (size > max) return new BundleRefused('BUNDLE_TOO_BIG', `the commits are more than ${max} bytes`)
    const room = !a.fits || (await a.fits(0).catch(() => true))
    return room ? null : new BundleRefused('NO_ROOM', 'this computer’s disk has no room for the commits')
  }
  try {
    const before = await wrong(0)
    if (before) throw before
    const cut = new AbortController()
    let over = false
    const looking = (async (): Promise<BundleRefused | null> => {
      for (;;) {
        await new Promise((r) => setTimeout(r, LOOK_MS))
        if (over) return null
        const refused = await wrong((await fs.stat(lock).catch(() => null))?.size ?? 0)
        if (refused) {
          cut.abort()
          return refused
        }
      }
    })()
    const made = await realGit(['bundle', 'create', '--quiet', a.file, ref, ...a.known.map((c) => `^${c}`)], { cwd: a.root, timeoutMs: GIT_WRITE_TIMEOUT_MS, signal: cut.signal }).finally(() => (over = true))
    const refused = await looking
    if (refused) throw refused
    if (!made.ok) throw new Error(`git could not pack the commits: ${said(made)}`)
    const { size } = await fs.stat(a.file)
    if (size > max) throw new BundleRefused('BUNDLE_TOO_BIG', `the commits are ${size} bytes, more than ${max}`)
    return { sha256: await sha256Of(a.file), bytes: size, commits: await countCommits(a.root, a.commit, a.known) }
  } catch (e) {
    for (const f of [a.file, lock]) await fs.rm(f, { force: true, maxRetries: 5, retryDelay: 100 })
    throw e
  } finally {
    await realGit(['update-ref', '-d', ref], { cwd: a.root })
  }
}

/** Takes the bundle in `file` into the repository under `ref`, once its bytes have the digest, it holds exactly `head`, and
 *  `base`, when it is given, is before that. Throws BundleRefused otherwise, and then there is no such ref. */
export async function takeBundle(a: { root: string; file: string; sha256: string; ref: string; head: string; base?: string }): Promise<void> {
  if ((await sha256Of(a.file)) !== a.sha256) throw new BundleRefused('BUNDLE_DAMAGED', 'the bytes that arrived are not the ones that were sent')
  const listed = await realGit(['bundle', 'list-heads', a.file], { cwd: a.root })
  if (!listed.ok) throw new BundleRefused('BUNDLE_DAMAGED', `git does not read what arrived: ${said(listed)}`)
  const [at = '', name = ''] = (lines(listed.stdout)[0] ?? '').split(' ')
  if (at !== a.head || lines(listed.stdout).length !== 1) throw new BundleRefused('HEAD_MISMATCH', `what arrived ends at ${at || 'nothing'}, not at ${a.head}`)
  // Nothing of the person's is touched: no tag, no FETCH_HEAD, no submodule, no clean-up started, and a bundle is a file
  // whatever they allow for others
  const quiet = (await gitVersionAtLeast(2, 29)) ? ['--no-write-fetch-head'] : []
  const fetched = await realGit(
    ['-c', 'protocol.file.allow=always', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', ...quiet, a.file, `+${name}:${a.ref}`],
    { cwd: a.root, timeoutMs: GIT_WRITE_TIMEOUT_MS }
  )
  if (!fetched.ok) {
    if (fetched.exitCode === undefined) throw new Error(`git did not take the commits: ${said(fetched)}`)
    throw new BundleRefused('BUNDLE_DAMAGED', `git does not take what arrived: ${said(fetched)}`)
  }
  if (a.base === undefined) return
  const after = await realGit(['merge-base', '--is-ancestor', a.base, a.head], { cwd: a.root })
  if (after.ok) return
  await realGit(['update-ref', '-d', a.ref], { cwd: a.root })
  if (after.exitCode === undefined) throw new Error(`git did not say whether ${a.base} is before ${a.head}: ${said(after)}`)
  throw new BundleRefused('BASE_MISMATCH', `${a.head} was not made on ${a.base}`)
}
