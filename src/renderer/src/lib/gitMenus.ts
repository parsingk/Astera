// The Git panel sidebar's right-click menus (git panel design §8): what each branch, remote branch and tag offers.
// Pure: GitPanel turns each entry into a menu item and its question.
import type { GitBranchRow } from '../../../core/git/panelTypes'

export type GitSideItem = { kind: 'branch'; row: GitBranchRow } | { kind: 'remoteBranch'; remote: string; name: string } | { kind: 'tag'; name: string }
export type GitMenuEntry = { action: 'checkout' | 'push' | 'rename' | 'delete' | 'deleteRemote' | 'pushTag'; remote?: string }

/** The current branch: push, rename. Another local branch: checkout, push, rename, delete. A remote branch: checkout,
 *  then a delete on its remote. A tag: a push per remote, the local delete, then a delete per remote. With no remote,
 *  no push and no remote delete; a remote branch whose remote is no longer configured offers nothing, as main refuses
 *  every write naming that remote. */
export function sideMenu(item: GitSideItem, remotes: readonly string[]): GitMenuEntry[] {
  const push: GitMenuEntry[] = remotes.length > 0 ? [{ action: 'push' }] : []
  switch (item.kind) {
    case 'branch':
      return item.row.current ? [...push, { action: 'rename' }] : [{ action: 'checkout' }, ...push, { action: 'rename' }, { action: 'delete' }]
    case 'remoteBranch':
      return remotes.includes(item.remote) ? [{ action: 'checkout' }, { action: 'deleteRemote', remote: item.remote }] : []
    case 'tag':
      return [...remotes.map((remote): GitMenuEntry => ({ action: 'pushTag', remote })), { action: 'delete' }, ...remotes.map((remote): GitMenuEntry => ({ action: 'deleteRemote', remote }))]
  }
}
