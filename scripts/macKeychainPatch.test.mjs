// The macOS release signs with CSC_LINK (release.yml), so electron-builder makes a temporary keychain with a random
// password, imports the Developer ID .p12 into it, and lets codesign use the key with `security set-key-partition-list`.
// app-builder-lib 26.15.3 passed that command the .p12's import password instead of the keychain's own, and the v1.5.6
// release failed there: "SecKeychainUnlock: The user name or passphrase you entered is not correct" (upstream #10066,
// fixed in 26.16.1 by #10172). A patch carried that fix until the lock moved to 26.18.1, which ships it; this test keeps
// a later electron-builder from bringing the bug back unnoticed.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, it, expect } from 'vitest'

const require = createRequire(import.meta.url)
const signing = readFileSync(require.resolve('app-builder-lib/out/codeSign/macCodeSign.js'), 'utf8')

describe('the macOS signing keychain', () => {
  it('unlocks the temporary keychain for codesign with its own password, not the certificate’s', () => {
    expect(signing).toMatch(/"set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", keychainPassword, keychainFile\]/)
    expect(signing).not.toMatch(/"set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", password, keychainFile\]/)
  })

  it('hands that password from where the keychain is made to where the certificates are imported', () => {
    expect(signing).toMatch(/const keychainPassword = \(0, crypto_1\.randomBytes\)\(32\)\.toString\("base64"\)/)
    expect(signing).toMatch(/return await importCerts\(keychainFile, certPaths, cscPasswords, keychainPassword\)/)
    expect(signing).toMatch(/async function importCerts\(keychainFile, paths, keyPasswords, keychainPassword\)/)
  })
})
