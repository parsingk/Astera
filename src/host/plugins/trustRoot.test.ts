// PE-C: the official trust root Astera ships with. Two root keys, each an Ed25519 public key, neither a test key: a build
// holding a test key is never released (scripts/check-trust-root.mjs, run by release.yml).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isEd25519PublicKey } from './catalogVerify'
import { OFFICIAL_CATALOG, keysUrl } from './trustRoot'
// @ts-expect-error the release check is a plain .mjs script with no types
import { trustRootProblem } from '../../../scripts/check-trust-root.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

describe('the official trust root', () => {
  it('holds two distinct Ed25519 root keys and no test key, so a release is not refused', () => {
    const keys = OFFICIAL_CATALOG.rootKeys
    expect(keys).toHaveLength(2)
    expect(new Set(keys.map((k) => k.id)).size).toBe(2)
    expect(new Set(keys.map((k) => k.publicKey)).size).toBe(2)
    for (const k of keys) expect(isEd25519PublicKey(k.publicKey), k.id).toBe(true)
    expect(trustRootProblem(readFileSync(path.join(here, 'trustRoot.ts'), 'utf8'))).toBeNull()
  })

  it('reads the official catalog and its key list from the registry’s Pages address', () => {
    expect(OFFICIAL_CATALOG.url).toBe('https://parsingk.github.io/astera-plugins/index.json')
    expect(keysUrl(OFFICIAL_CATALOG.url)).toBe('https://parsingk.github.io/astera-plugins/keys.json')
  })
})
