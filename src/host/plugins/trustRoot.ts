// The official catalog Astera trusts with no setup (PE-C, trust root design "What the app trusts"). Two root keys,
// kept offline by the maintainer, sign `keys.json` beside the index; that list names the catalog keys that sign
// `index.json`. A stolen catalog key is retired by a new root-signed list with no app update; a stolen root key is
// replaced by an app release that drops it and raises `rootEpoch`, which also restarts the key list's floor.
//
// The two keys below are test placeholders: only their public halves were ever printed, so nothing can sign for them.
// The real root public keys replace them before any release, and the release workflow refuses a build that still holds
// a `test-` key id (scripts/check-trust-root.mjs).
import path from 'node:path'
import type { CatalogKey } from './catalogVerify'
import { isHttpsUrl } from './fetchBytes'

export interface OfficialCatalog {
  url: string
  /** Raised by the app release that replaces a root key; a higher epoch than the floor's starts the key list over. */
  rootEpoch: number
  rootKeys: CatalogKey[]
}

export const OFFICIAL_CATALOG: OfficialCatalog = {
  url: 'https://parsingk.github.io/astera-plugins/index.json',
  rootEpoch: 1,
  rootKeys: [
    { id: 'test-root-a', publicKey: 'MCowBQYDK2VwAyEAxTGGSPZk36tFTUXOeOUPyUkkxXqyOrx2XHiSbdqD630=' },
    { id: 'test-root-b', publicKey: 'MCowBQYDK2VwAyEAs3UKNVAVzkD4+EaIH9SBAFalJivmePFUL7xuDuxe8jU=' }
  ]
}

/** The key list's address: `keys.json` beside the index. */
export function keysUrl(indexUrl: string): string {
  return isHttpsUrl(indexUrl) ? new URL('keys.json', indexUrl).href : path.join(path.dirname(indexUrl), 'keys.json')
}
