// What the App Store and Google Play ask of the app itself (docs/mobile-release.md).
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { expect, it } from 'vitest'
import config from '../app.config'

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')
const { withUpload, UPLOAD } = createRequire(import.meta.url)('../plugins/upload') as { withUpload(gradle: string): string; UPLOAD: string }

it('has one version and one build number for both', () => {
  expect(config.version).toBe((JSON.parse(read('../package.json')) as { version: string }).version)
  expect(config.version).toMatch(/^[1-9]\d*\.\d+\.\d+$/)
  const build = config.android!.versionCode!
  expect(Number.isInteger(build) && build > 0).toBe(true)
  expect(config.ios!.buildNumber).toBe(String(build))
})
it('says that its encryption is only what everybody has', () => expect(config.ios!.config!.usesNonExemptEncryption).toBe(false))

/** Of Apple's list, those a module could name in Swift, and the reason that is ours. */
const REASONED = [
  { names: /volumeAvailableCapacity|volumeTotalCapacity|systemFreeSize|systemSize|\bstatv?fs\b/, type: 'DiskSpace', reasons: ['E174.1'] },
  { names: /UserDefaults/, type: 'UserDefaults', reasons: [] },
  { names: /systemUptime|mach_absolute_time/, type: 'SystemBootTime', reasons: [] },
  { names: /creationDate|modificationDate|contentModificationDate|\bf?l?stat\(/, type: 'FileTimestamp', reasons: [] },
  { names: /activeInputModes/, type: 'ActiveKeyboards', reasons: [] }
]
it('says why it asks an iPhone what Apple wants a reason for, and that it collects nothing', () => {
  const folder = new URL('../modules/astera-link/ios/', import.meta.url)
  const swift = readdirSync(folder).filter((f) => f.endsWith('.swift')).map((f) => readFileSync(new URL(f, folder), 'utf8')).join('\n')
  const { NSPrivacyAccessedAPITypes, ...rest } = config.ios!.privacyManifests!
  expect(rest).toEqual({ NSPrivacyTracking: false, NSPrivacyTrackingDomains: [], NSPrivacyCollectedDataTypes: [] })
  const used = REASONED.filter((r) => r.names.test(swift)).map((r) => ({ NSPrivacyAccessedAPIType: `NSPrivacyAccessedAPICategory${r.type}`, NSPrivacyAccessedAPITypeReasons: r.reasons }))
  expect(NSPrivacyAccessedAPITypes).toEqual(used)
})

const GRADLE = `android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution!
            signingConfig signingConfigs.debug
            minifyEnabled true
        }
    }
}
`
it('is not signed for Google Play with a key everybody has', () => {
  const made = withUpload(GRADLE)
  expect(made.split('\n').filter((l) => l.includes('signingConfig '))).toEqual(['            signingConfig signingConfigs.debug', `            signingConfig project.hasProperty('${UPLOAD}') ? null : signingConfigs.debug`])
  // `-P<name>` alone gives it an empty value, which Groovy takes for false
  expect(made).not.toContain('findProperty')
  // Made twice is made once
  expect(withUpload(made)).toBe(made)
  expect(() => withUpload('android {}')).toThrow('app/build.gradle')
})
