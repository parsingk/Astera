// The official catalog Astera trusts with no setup (PE-C, trust root design "What the app trusts"). Two root keys,
// kept offline by the maintainer, sign `keys.json` beside the index; that list names the catalog keys that sign
// `index.json`. A stolen catalog key is retired by a new root-signed list with no app update; a stolen root key is
// replaced by an app release that drops it and raises `rootEpoch`, which also restarts the key list's floor.
//
// The two root keys below were made offline on the maintainer's computer on 2026-12-02; their private halves never
// enter GitHub. The release workflow refuses a build whose root key ids start with `test-` (scripts/check-trust-root.mjs),
// so a build made with test keys during development is never released.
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
    { id: 'root-2026-a', publicKey: 'MCowBQYDK2VwAyEAjv4R9giJooMXKXXX/B1rgn6zp9/tsJN0ywEsoDrZYNQ=' },
    { id: 'root-2026-b', publicKey: 'MCowBQYDK2VwAyEAnxfIk2OkQs4SKmstT7kjYzIZ3OdvIjIcVscHU671chM=' }
  ]
}

/** The key list's address: `keys.json` beside the index. */
export function keysUrl(indexUrl: string): string {
  return isHttpsUrl(indexUrl) ? new URL('keys.json', indexUrl).href : path.join(path.dirname(indexUrl), 'keys.json')
}
