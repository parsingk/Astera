// Which version is installed now where this Astera was launched from (remote update design §5.1). The Host package is
// replaced under a running Host: the deb puts new files at the same path, the tarball's link is pointed at another
// folder. The path the program was called by, followed again each time, answers for both.
import path from 'node:path'
import { HOST_MANIFEST, packageVersionOf } from './installKind'

export interface Installed {
  version: string
  /** The package's tree root. */
  root: string
}

/** The Host package `launchedAs` leads to now, or the one at `ownRoot` when there is no such path or it leads nowhere.
 *  Null where the tree is no Host package. `realpath` answers null for a path that is not there. */
export function installedAt(a: {
  launchedAs: string | null
  ownRoot: string
  realpath: (p: string) => string | null
  readFile: (p: string) => string | null
}): Installed | null {
  const program = a.launchedAs === null ? null : a.realpath(a.launchedAs)
  // The program is <root>/bin/astera (scripts/host-package-linux.mjs)
  const root = program === null ? a.ownRoot : path.dirname(path.dirname(program))
  const text = a.readFile(path.join(root, HOST_MANIFEST))
  const version = text === null ? null : packageVersionOf(text)
  return version === null ? null : { version, root }
}
