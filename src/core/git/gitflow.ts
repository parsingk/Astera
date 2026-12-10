// Git-flow's settings and branches (git panel design §10, board G5e 3). Node-free: main reads git config with it, and
// the panel's menu asks it which kind the current branch is. The settings are the ones the git-flow program (AVH)
// writes, so a repository set up with it reads as configured.
import type { GitFlowConfig, GitFlowKind } from './panelTypes'

const NUL = String.fromCharCode(0)
const KINDS: readonly GitFlowKind[] = ['feature', 'release', 'hotfix']

const KEYS: [string, keyof GitFlowConfig][] = [
  ['gitflow.branch.master', 'production'],
  ['gitflow.branch.develop', 'develop'],
  ['gitflow.prefix.feature', 'feature'],
  ['gitflow.prefix.release', 'release'],
  ['gitflow.prefix.hotfix', 'hotfix'],
  ['gitflow.prefix.versiontag', 'versionTag']
]

/** The settings git holds, from `git config -z --get-regexp ^gitflow\.` (each entry `key\nvalue\0`, keys as git
 *  lowercases them), whichever are set. A key set more than once (system, global, local) takes its last value, as
 *  `git config --get` does; gitflow.branch.main stands for the production branch when master is not set. */
export function readFlowKeys(stdout: string): Partial<GitFlowConfig> {
  const v = new Map<string, string>()
  for (const entry of stdout.split(NUL)) {
    const nl = entry.indexOf('\n')
    if (nl > 0) v.set(entry.slice(0, nl), entry.slice(nl + 1))
  }
  const out: Partial<GitFlowConfig> = {}
  for (const [key, field] of KEYS) {
    const value = v.get(key)
    if (value !== undefined) out[field] = value
  }
  if (!out.production && v.get('gitflow.branch.main')) out.production = v.get('gitflow.branch.main')
  return out
}

/** The settings, or null unless the production and develop branches and the three prefixes are all set. */
export function parseFlowConfig(stdout: string): GitFlowConfig | null {
  const k = readFlowKeys(stdout)
  const cfg: GitFlowConfig = {
    production: k.production ?? '',
    develop: k.develop ?? '',
    feature: k.feature ?? '',
    release: k.release ?? '',
    hotfix: k.hotfix ?? '',
    versionTag: k.versionTag ?? ''
  }
  return cfg.production && cfg.develop && cfg.feature && cfg.release && cfg.hotfix ? cfg : null
}

/** The remote a setup takes a missing branch from: origin when configured, else the only remote; none otherwise. */
export function flowRemote(remotes: readonly string[]): string | null {
  return remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0] : null
}

export interface GitFlowSetupPlan {
  production: 'local' | 'track' | 'missing'
  develop: 'local' | 'track' | 'fromProduction'
  remote: string | null
}

/** What setup does with each branch, as the git-flow program does: a local one is used; a missing one the remote has
 *  is made tracking it; a missing develop the remote lacks is made at the production branch, and a production branch
 *  found nowhere refuses the setup. `remoteBranches`: the remote's branch names without the remote. */
export function flowSetupPlan(cfg: Pick<GitFlowConfig, 'production' | 'develop'>, local: readonly string[], remote: string | null, remoteBranches: readonly string[]): GitFlowSetupPlan {
  const onRemote = (b: string): boolean => remote !== null && remoteBranches.includes(b)
  return {
    production: local.includes(cfg.production) ? 'local' : onRemote(cfg.production) ? 'track' : 'missing',
    develop: local.includes(cfg.develop) ? 'local' : onRemote(cfg.develop) ? 'track' : 'fromProduction',
    remote
  }
}

/** Which kind of flow branch `branch` is, and its name after the prefix; null for any other branch. */
export function flowBranchOf(branch: string, cfg: GitFlowConfig): { kind: GitFlowKind; name: string } | null {
  for (const kind of KINDS) {
    const prefix = cfg[kind]
    if (branch.startsWith(prefix) && branch.length > prefix.length) return { kind, name: branch.slice(prefix.length) }
  }
  return null
}

/** Where a finish merges the branch, in order: a feature into develop; a release or hotfix into production (where its
 *  tag goes), then develop. */
export function flowTargets(kind: GitFlowKind, cfg: GitFlowConfig): string[] {
  return kind === 'feature' ? [cfg.develop] : [cfg.production, cfg.develop]
}
