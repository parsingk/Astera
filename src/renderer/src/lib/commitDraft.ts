// The commit box's text per work tree (git panel design §7): kept while the app runs, so switching repository, closing
// the Git tab or committing elsewhere does not lose a message being written. Not saved across a restart.
import { foldPathCase } from '../../../core/files/paths'

const drafts = new Map<string, string>()

export function getDraft(root: string, platform?: string): string {
  return drafts.get(foldPathCase(root, platform)) ?? ''
}

/** Blank text drops the draft. */
export function setDraft(root: string, text: string, platform?: string): void {
  const key = foldPathCase(root, platform)
  if (text.trim() === '') drafts.delete(key)
  else drafts.set(key, text)
}
