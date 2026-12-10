// The Git panel's right-click menus (git panel design §8 to §10): what each branch, remote, remote branch, tag, stash,
// submodule and history row offers, and the Git-flow button's menu.
// Pure: GitPanel turns each entry into a menu item and its question.
import { flowBranchOf } from '../../../core/git/gitflow'
import type { GitBranchRow, GitFlowFinish, GitFlowKind, GitFlowState, GitStash, GitSubmodule } from '../../../core/git/panelTypes'

export type GitSideItem =
  | { kind: 'branch'; row: GitBranchRow }
  | { kind: 'remote'; name: string }
  | { kind: 'remoteBranch'; remote: string; name: string }
  | { kind: 'tag'; name: string }
  | { kind: 'stash'; stash: GitStash }
  | { kind: 'submodule'; sub: GitSubmodule }
export type GitMenuEntry = {
  action:
    | 'checkout'
    | 'merge'
    | 'rebase'
    | 'push'
    | 'rename'
    | 'delete'
    | 'deleteRemote'
    | 'pushTag'
    | 'applyStash'
    | 'dropStash'
    | 'fetchRemote'
    | 'renameRemote'
    | 'removeRemote'
    | 'updateSubmodule'
    | 'openSubmodule'
    | 'copySubmodulePath'
  remote?: string
  /** Shown but not offered: the entry says what exists, and why it does nothing now is the row's chip. */
  disabled?: boolean
}
export type GitRowEntry = { action: 'branchHere' | 'tagHere' | 'merge' | 'rebase' | 'cherryPick' | 'revert' | 'reset' | 'interactiveRebase' | 'compare' }
/** busy: an operation is in progress or there is no commit yet, so nothing that moves HEAD is offered. */
type MenuContext = { busy: boolean }

/** The current branch: push, rename. Another local branch: checkout, merge, rebase, push, rename, delete. A remote
 *  branch: checkout, merge, rebase, then a delete on its remote. A tag: a push per remote, the local delete, then a delete
 *  per remote. With no remote, no push and no remote delete; a remote branch whose remote is no longer configured offers
 *  nothing, as main refuses every write naming that remote. While busy, no merge or rebase. */
export function sideMenu(item: GitSideItem, remotes: readonly string[], ctx: MenuContext): GitMenuEntry[] {
  const push: GitMenuEntry[] = remotes.length > 0 ? [{ action: 'push' }] : []
  const into: GitMenuEntry[] = ctx.busy ? [] : [{ action: 'merge' }, { action: 'rebase' }]
  switch (item.kind) {
    case 'branch':
      return item.row.current ? [...push, { action: 'rename' }] : [{ action: 'checkout' }, ...into, ...push, { action: 'rename' }, { action: 'delete' }]
    case 'remote':
      // None moves HEAD, so the same while busy
      return [{ action: 'fetchRemote' }, { action: 'renameRemote' }, { action: 'removeRemote' }]
    case 'remoteBranch':
      return remotes.includes(item.remote) ? [{ action: 'checkout' }, ...into, { action: 'deleteRemote', remote: item.remote }] : []
    case 'tag':
      return [...remotes.map((remote): GitMenuEntry => ({ action: 'pushTag', remote })), { action: 'delete' }, ...remotes.map((remote): GitMenuEntry => ({ action: 'deleteRemote', remote }))]
    case 'stash':
      // Applying rewrites working files, so not during an operation; dropping touches only the list
      return ctx.busy ? [{ action: 'dropStash' }] : [{ action: 'applyStash' }, { action: 'dropStash' }]
    case 'submodule':
      // git skips an unmerged submodule and says nothing went wrong; one with no checkout has nothing to open
      return [
        { action: 'updateSubmodule', ...(item.sub.state === 'conflict' ? { disabled: true } : {}) },
        { action: 'openSubmodule', ...(item.sub.state === 'uninitialized' ? { disabled: true } : {}) },
        { action: 'copySubmodulePath' }
      ]
  }
}

/** A history row's menu: a branch or a tag here, then what moves HEAD. The HEAD row is not merged, rebased onto or
 *  cherry-picked (each would do nothing); while busy only the branch and the tag. After reset, 이후 커밋 대화형 리베이스
 *  on a row below HEAD when a branch is checked out (`branch`; the dialog says when the row is not this branch's). Last,
 *  두 커밋 비교에 추가 when another commit was selected before (`compareWith`), busy or not: comparing reads only. */
export function rowMenu(hash: string, ctx: { head: string | null; busy: boolean; branch?: boolean; compareWith?: string | null }): GitRowEntry[] {
  const here: GitRowEntry[] = [{ action: 'branchHere' }, { action: 'tagHere' }]
  const compare: GitRowEntry[] = ctx.compareWith && ctx.compareWith !== hash ? [{ action: 'compare' }] : []
  if (ctx.busy) return [...here, ...compare]
  const onto: GitRowEntry[] = hash === ctx.head ? [] : [{ action: 'merge' }, { action: 'rebase' }, { action: 'cherryPick' }]
  const later: GitRowEntry[] = hash !== ctx.head && ctx.branch === true ? [{ action: 'interactiveRebase' }] : []
  return [...here, ...onto, { action: 'revert' }, { action: 'reset' }, ...later, ...compare]
}

export type GitFlowEntry =
  | { action: 'heading' }
  | { action: 'separator' }
  | { action: 'setup' }
  | { action: 'start'; kind: GitFlowKind; disabled?: boolean }
  | { action: 'finish'; kind: GitFlowKind; name: string; disabled?: boolean }
  | { action: 'resume'; finish: GitFlowFinish; disabled?: boolean }
  | { action: 'forget' }

/** The Git-flow button's menu (board G5e 3): setup alone until git-flow is set up; then the three starts, and below
 *  them a finish of the current branch when it is a flow branch, or else a finish that stopped part way to resume or
 *  drop. While busy (a write running, an operation stopped) only dropping is on. */
export function flowMenu(state: GitFlowState, branch: string | null, busy: boolean): GitFlowEntry[] {
  const cfg = state.config
  if (cfg === null) return [{ action: 'setup' }]
  const off = busy ? { disabled: true } : {}
  const out: GitFlowEntry[] = [{ action: 'heading' }, ...(['feature', 'release', 'hotfix'] as const).map((kind): GitFlowEntry => ({ action: 'start', kind, ...off }))]
  const here = branch === null ? null : flowBranchOf(branch, cfg)
  if (here !== null) out.push({ action: 'separator' }, { action: 'finish', kind: here.kind, name: here.name, ...off })
  else if (state.pending !== null) out.push({ action: 'separator' }, { action: 'resume', finish: state.pending, ...off }, { action: 'forget' })
  return out
}
