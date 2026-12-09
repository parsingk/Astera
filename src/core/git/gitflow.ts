// Git-flow's settings and branches (git panel design §10, board G5e 3). Node-free: main reads git config with it, and
// the panel's menu asks it which kind the current branch is. The settings are the ones the git-flow program (AVH)
// writes, so a repository set up with it reads as configured.
import type { GitFlowConfig, GitFlowKind } from './panelTypes'

const NUL = String.fromCharCode(0)
const KINDS: readonly GitFlowKind[] = ['feature', 'release', 'hotfix']

/** The settings from `git config -z --get-regexp ^gitflow\.` (each entry `key\nvalue\0`, keys as git lowercases them),
 *  or null unless the production and develop branches and the three prefixes are all set. */
export function parseFlowConfig(stdout: string): GitFlowConfig | null {
  const v = new Map<string, string>()
  for (const entry of stdout.split(NUL)) {
    const nl = entry.indexOf('\n')
    if (nl > 0 && !v.has(entry.slice(0, nl))) v.set(entry.slice(0, nl), entry.slice(nl + 1))
  }
  const production = v.get('gitflow.branch.master') || v.get('gitflow.branch.main') || ''
  const cfg: GitFlowConfig = {
    production,
    develop: v.get('gitflow.branch.develop') ?? '',
    feature: v.get('gitflow.prefix.feature') ?? '',
    release: v.get('gitflow.prefix.release') ?? '',
    hotfix: v.get('gitflow.prefix.hotfix') ?? '',
    versionTag: v.get('gitflow.prefix.versiontag') ?? ''
  }
  return cfg.production && cfg.develop && cfg.feature && cfg.release && cfg.hotfix ? cfg : null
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
