// The Git panel's git-flow (git panel design §10, boards G5e 3 and 4): setup, start and finish, with the settings the
// git-flow program (AVH) writes, so a repository set up with it reads as configured. A finish is several steps (merges,
// a tag, a delete); a marker in the git dir names it from before the first step until after the last, so one that
// stopped on conflicts is resumed by the same finish once the person has pressed 계속, and every step done already is
// skipped: a merge whose branch the target holds, a tag that holds the branch. None throws.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { git } from '../../core/worktrees/git'
import { flowRemote, flowSetupPlan, flowTargets, parseFlowConfig, readFlowKeys } from '../../core/git/gitflow'
import type { GitFlowConfig, GitFlowFinish, GitFlowKind, GitFlowStart, GitFlowState, GitWriteReply } from '../../core/git/panelTypes'
import { merge } from './operations'
import { readOperation } from './reads'
import { thrown, write, type Run } from '../../core/git/writes'

const READ = { timeoutMs: 30_000 }
const MARKER = 'astera-flow-finish.json'
const OK: GitWriteReply = { ok: true }
const MOVED: GitWriteReply = { ok: false, reason: 'moved', output: '' }
const failed = (output = ''): GitWriteReply => ({ ok: false, reason: 'failed', output })
const KINDS: readonly GitFlowKind[] = ['feature', 'release', 'hotfix']

/** The gitflow settings as git prints them: '' when none is set, undefined when git gave no answer. */
async function configText(root: string, run: Run): Promise<string | undefined> {
  const r = await run(['config', '-z', '--get-regexp', '^gitflow\\.'], { cwd: root, ...READ })
  // git config answers 1 when no key matches
  if (!r.ok) return r.exitCode === 1 ? '' : undefined
  return r.stdout
}

async function readConfig(root: string, run: Run): Promise<GitFlowConfig | null | undefined> {
  const text = await configText(root, run)
  return text === undefined ? undefined : parseFlowConfig(text)
}

/** Branch names under refs/heads, or under refs/remotes/<remote>/ without it. */
async function branchNames(root: string, prefix: string, run: Run): Promise<string[]> {
  const r = await run(['for-each-ref', '--format=%(refname)', prefix], { cwd: root, ...READ })
  return r.ok ? r.stdout.split('\n').filter((l) => l.startsWith(prefix)).map((l) => l.slice(prefix.length)) : []
}

async function markerPath(root: string, run: Run): Promise<string | null> {
  const r = await run(['rev-parse', '--git-path', MARKER], { cwd: root, ...READ })
  return r.ok && r.stdout.trim() !== '' ? path.resolve(root, r.stdout.trim()) : null
}

/** The finish a marker names, or null when there is none or it is not one the panel wrote. */
async function readMarker(root: string, run: Run): Promise<GitFlowFinish | null> {
  const file = await markerPath(root, run)
  if (file === null) return null
  try {
    const m = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<GitFlowFinish>
    if (!KINDS.includes(m.kind as GitFlowKind) || typeof m.name !== 'string' || typeof m.tag !== 'string' || typeof m.deleteBranch !== 'boolean') return null
    return { kind: m.kind as GitFlowKind, name: m.name, tag: m.tag, deleteBranch: m.deleteBranch }
  } catch {
    return null
  }
}

async function exists(root: string, ref: string, run: Run): Promise<boolean> {
  return (await run(['rev-parse', '--verify', '-q', ref], { cwd: root, ...READ })).ok
}

async function holds(root: string, target: string, branch: string, run: Run): Promise<boolean> {
  return (await run(['merge-base', '--is-ancestor', branch, target], { cwd: root, ...READ })).ok
}

async function currentBranch(root: string, run: Run): Promise<string | null> {
  const r = await run(['symbolic-ref', '-q', 'HEAD'], { cwd: root, ...READ })
  const ref = r.ok ? r.stdout.trim() : ''
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null
}

const sameFinish = (a: GitFlowFinish, b: GitFlowFinish): boolean => a.kind === b.kind && a.name === b.name && a.tag === b.tag && a.deleteBranch === b.deleteBranch

/** The settings, and a finish that stopped part way; a marker whose branch is gone (deleted by hand, or by the last
 *  step) is not one to resume. Null when git gave no answer. */
export async function readFlow(root: string, run: Run = git): Promise<GitFlowState | null> {
  const text = await configText(root, run)
  if (text === undefined) return null
  const config = parseFlowConfig(text)
  const m = config === null ? null : await readMarker(root, run)
  const pending = m !== null && config !== null && (await exists(root, `refs/heads/${config[m.kind]}${m.name}`, run)) ? m : null
  return { config, pending, found: readFlowKeys(text) }
}

/** Writes the settings, the bugfix and support prefixes too unless set already, and makes a missing production or
 *  develop branch as the git-flow program does (flowSetupPlan): tracking the remote's branch of that name when the
 *  remote has one, develop at the production branch otherwise. No switch: no working file changes. A production
 *  branch found nowhere is refused before anything is written. */
export async function setupFlow(root: string, cfg: GitFlowConfig, run: Run = git): Promise<GitWriteReply> {
  try {
    const remotes = await run(['remote'], { cwd: root, ...READ })
    const remote = flowRemote(remotes.ok ? remotes.stdout.split('\n').filter(Boolean) : [])
    const remoteBranches = remote === null ? [] : await branchNames(root, `refs/remotes/${remote}/`, run)
    const plan = flowSetupPlan(cfg, await branchNames(root, 'refs/heads/', run), remote, remoteBranches)
    if (plan.production === 'missing') return failed()
    const make = async (branch: string, how: 'local' | 'track' | 'fromProduction' | 'missing'): Promise<GitWriteReply> =>
      how === 'track'
        ? write(root, ['branch', '--track', branch, `refs/remotes/${remote}/${branch}`], run)
        : how === 'fromProduction'
          ? write(root, ['branch', '--no-track', branch, `refs/heads/${cfg.production}`], run)
          : OK
    for (const [branch, how] of [[cfg.production, plan.production], [cfg.develop, plan.develop]] as const) {
      const made = await make(branch, how)
      if (!made.ok) return made
    }
    const keys: [string, string][] = [
      ['gitflow.branch.master', cfg.production],
      ['gitflow.branch.develop', cfg.develop],
      ['gitflow.prefix.feature', cfg.feature],
      ['gitflow.prefix.release', cfg.release],
      ['gitflow.prefix.hotfix', cfg.hotfix],
      ['gitflow.prefix.versiontag', cfg.versionTag]
    ]
    for (const [key, fallback] of [['gitflow.prefix.bugfix', 'bugfix/'], ['gitflow.prefix.support', 'support/']] as const) {
      if (!(await run(['config', '--get', key], { cwd: root, ...READ })).ok) keys.push([key, fallback])
    }
    for (const [key, value] of keys) {
      const set = await write(root, ['config', key, value], run)
      if (!set.ok) return set
    }
    return OK
  } catch (e) {
    return thrown(e)
  }
}

/** A new flow branch: a hotfix from the production branch, a feature or release from develop; switched to. */
export async function startFlow(root: string, req: GitFlowStart, run: Run = git): Promise<GitWriteReply> {
  try {
    const cfg = await readConfig(root, run)
    if (!cfg) return failed()
    if ((await readOperation(root, run)) !== null) return MOVED
    const base = req.kind === 'hotfix' ? cfg.production : cfg.develop
    return await write(root, ['switch', '-c', `${cfg[req.kind]}${req.name}`, `refs/heads/${base}`], run)
  } catch (e) {
    return thrown(e)
  }
}

/** Merges the flow branch into its targets with merge commits (a release or hotfix into production, tagged there, then
 *  develop; a feature into develop), ends on develop and deletes the branch when asked. Refused as `moved` while an
 *  operation is in progress, or when HEAD is not on the branch and no marker names this same finish; `exists` before
 *  any step when the tag names a commit that does not hold the branch. Stops on the first step git refuses, the marker
 *  kept. A delete git refuses (the branch unmerged in its upstream) ends the finish with git's words: every merge and
 *  the tag are done, so there is nothing left to resume. */
export async function finishFlow(root: string, req: GitFlowFinish, run: Run = git): Promise<GitWriteReply> {
  try {
    const cfg = await readConfig(root, run)
    const file = await markerPath(root, run)
    if (!cfg || file === null) return failed()
    if ((await readOperation(root, run)) !== null) return MOVED
    const branch = `${cfg[req.kind]}${req.name}`
    const marked = await readMarker(root, run)
    const resuming = marked !== null && sameFinish(marked, req)
    if (!resuming && (await currentBranch(root, run)) !== branch) return MOVED
    if (!(await exists(root, `refs/heads/${branch}`, run))) return MOVED
    // Uncommitted changes would ride from target to target and land nowhere they belong, as the git-flow program
    // refuses; untracked files and submodules that moved stay where they are
    const status = await run(['status', '--porcelain', '--untracked-files=no', '--ignore-submodules=all'], { cwd: root, ...READ })
    if (!status.ok) return failed(status.stderr.trim())
    if (status.stdout.trim() !== '') return { ok: false, reason: 'dirty', output: '' }
    const tag = req.kind === 'feature' ? '' : req.tag
    const tagRef = `refs/tags/${tag}`
    if (tag !== '' && (await exists(root, tagRef, run)) && !(await holds(root, `${tagRef}^{commit}`, `refs/heads/${branch}`, run))) {
      return { ok: false, reason: 'exists', output: '' }
    }
    await fs.writeFile(file, JSON.stringify(req), 'utf8')
    for (const target of flowTargets(req.kind, cfg)) {
      if (!(await holds(root, `refs/heads/${target}`, `refs/heads/${branch}`, run))) {
        const moved = await write(root, ['switch', '--no-guess', target], run)
        if (!moved.ok) return moved
        const merged = await merge(root, { target: { branch }, noFf: true }, run)
        if (!merged.ok) return merged
      }
      if (target === cfg.production && tag !== '' && !(await exists(root, tagRef, run))) {
        const tagged = await write(root, ['tag', '-a', '-m', tag, tag, `refs/heads/${cfg.production}`], run, { commit: true })
        if (!tagged.ok) return tagged
      }
    }
    if ((await currentBranch(root, run)) !== cfg.develop) {
      const back = await write(root, ['switch', '--no-guess', cfg.develop], run)
      if (!back.ok) return back
    }
    const deleted = req.deleteBranch ? await write(root, ['branch', '-d', branch], run) : OK
    await fs.rm(file, { force: true })
    return deleted
  } catch (e) {
    return thrown(e)
  }
}

/** 이어가지 않기: the marker goes, and the finish is not offered again. */
export async function forgetFlow(root: string, run: Run = git): Promise<GitWriteReply> {
  try {
    const file = await markerPath(root, run)
    if (file !== null) await fs.rm(file, { force: true })
    return OK
  } catch (e) {
    return thrown(e)
  }
}
