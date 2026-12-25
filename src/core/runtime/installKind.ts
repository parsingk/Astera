// What kind of install runs this CLI (headless Host package design §4): the Host package's tree carries a manifest at
// its root; the app runs under Electron; anything else is a build from source.

import path from 'node:path'

/** host-manifest.json at the Host package's tree root, written by scripts/host-package-linux.mjs. */
export interface HostManifest {
  kind: 'host-package'
  version: string
  node: string
  arch: string
  glibc: string
  /** HOST_PROTOCOL (packages/client/src/protocol.ts): what this install's Host speaks. */
  hostProtocol: number
  /** CLI_PROTOCOL: what `astera version` reports. */
  cliProtocol: number
}

export interface InstallInfo {
  kind: 'host-package' | 'app' | 'source'
  version: string
  node: string
  arch: string
}

export const HOST_MANIFEST = 'host-manifest.json'

const isManifest = (v: unknown): v is HostManifest => {
  const o = v as Partial<HostManifest> | null
  return typeof o === 'object' && o !== null && o.kind === 'host-package' && typeof o.version === 'string' && o.version !== ''
}

/** The version a manifest names, or null when it is not a Host package's. */
export function packageVersionOf(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return isManifest(parsed) ? parsed.version : null
  } catch {
    return null
  }
}

/** cliEntry: the running cli.js. The manifest is looked for at <cliEntry>/../../../host-manifest.json (the tree root:
 *  the package ships cli.js at app/out/main/cli.js). */
export function installOf(a: {
  cliEntry: string
  version: string
  nodeVersion: string
  arch: string
  electron: boolean
  readFile: (p: string) => string | null
}): InstallInfo {
  const text = a.readFile(path.join(path.dirname(a.cliEntry), '..', '..', '..', HOST_MANIFEST))
  const version = text === null ? null : packageVersionOf(text)
  if (version !== null) return { kind: 'host-package', version, node: a.nodeVersion, arch: a.arch }
  return { kind: a.electron ? 'app' : 'source', version: a.version, node: a.nodeVersion, arch: a.arch }
}
