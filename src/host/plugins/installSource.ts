// Where a plugin comes from, and whether an install changes that (PE-D part 1, design "Source pinning"). A kind change,
// another folder path, or a catalog install from another index or publisher is a change, which the approval must name;
// npm over npm (the npm name is the plugin's id) and a package file over a package file (each release has its own file,
// and its sha256 is shown) never are. A catalog record from before PE-D part 1 has no index or publisher: unknown matches.
import type { PluginRecord } from './registry'

export type InstallSource = PluginRecord['source']

/** The source as the approval carries it back (`expect.replaces`): what the comparison looks at, and nothing else. */
export function sourceKey(s: InstallSource): string {
  switch (s.kind) {
    case 'folder':
      return `folder:${s.path}`
    case 'npm':
      return 'npm'
    case 'file':
      return 'file'
    case 'catalog':
      return `catalog:${s.index ?? '*'}|${s.publisher ?? '*'}`
  }
}

/** Where a plugin came from, in a sentence's words (the Host's refusal and the CLI's approval are in English; the app
 *  words it in the person's language from the source itself). */
export function describeSource(s: InstallSource): string {
  switch (s.kind) {
    case 'folder':
      return `the folder ${s.path}`
    case 'npm':
      return 'npm'
    case 'file':
      return 'a package file'
    case 'catalog':
      return s.index !== undefined
        ? `the catalog ${s.index}${s.publisher !== undefined ? `, published by ${s.publisher}` : ''}`
        : 'a catalog'
  }
}

/** Whether installing from `incoming` changes where the installed plugin (`installed`) comes from. */
export function sourceChanged(installed: InstallSource, incoming: InstallSource): boolean {
  if (installed.kind !== incoming.kind) return true
  if (installed.kind === 'folder' && incoming.kind === 'folder') return installed.path !== incoming.path
  if (installed.kind === 'catalog' && incoming.kind === 'catalog') {
    const differs = (a: string | undefined, b: string | undefined): boolean => a !== undefined && b !== undefined && a !== b
    return differs(installed.index, incoming.index) || differs(installed.publisher, incoming.publisher)
  }
  return false
}
