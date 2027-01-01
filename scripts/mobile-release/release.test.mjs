// The apps for the two stores (docs/mobile-release.md): what is decided before anything is built. The builds themselves need a
// person's own tools, and the iPhone's a Mac.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { said } from '../mac-check/mobile.mjs'
import { exportOptions, isSigned, nameOf, refusal, teamOf, unknownIn, without } from './release.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (f) => readFileSync(path.join(root, f), 'utf8')
const TEAM = 'AB12CD34EF'

describe('an app for a store', () => {
  it('is named by its version, its number and its commit', () =>
    expect(nameOf({ version: '1.0.0', build: 1, commit: '875f42799c0ffee' }, 'aab')).toBe('astera-1.0.0-1-875f42799.aab'))

  it('is made of a commit, not of what is on a desk', () => {
    expect(refusal('')).toBeNull()
    expect(refusal(' M apps/mobile/app.config.ts\n?? new.ts\n')).toContain('2개')
    expect(refusal(null)).toContain('git')
  })

  it('knows a bundle that somebody signed', () => {
    expect(isSigned('BundleConfig.pb\nbase/dex/classes.dex\nMETA-INF/com/android/build/gradle/app-metadata.properties\n')).toBe(false)
    for (const kind of ['RSA', 'DSA', 'EC', 'SF']) expect(isSigned(`base/\r\nMETA-INF/ANDROIDD.${kind}\r\n`)).toBe(true)
  })
})

describe('the upload of the iPhone app', () => {
  it('takes a team as Apple writes one', () => {
    expect(teamOf(['--upload', '--team', TEAM])).toBe(TEAM)
    for (const bad of [[], ['--team'], ['--team', 'ab12cd34ef'], ['--team', 'AB12CD34E'], ['--team', '--upload'], ['--team', `${TEAM}</string>`]]) expect(teamOf(bad)).toBeNull()
  })
  it('goes to App Store Connect with the number the app has', () => {
    const { text, keys } = exportOptions(TEAM)
    expect(text).toContain('<key>method</key>\n  <string>app-store-connect</string>')
    expect(text).toContain('<key>destination</key>\n  <string>upload</string>')
    expect(text).toContain('<key>signingStyle</key>\n  <string>automatic</string>')
    expect(text).toContain(`<key>teamID</key>\n  <string>${TEAM}</string>`)
    expect(text).toContain('<key>manageAppVersionAndBuildNumber</key>\n  <false/>')
    expect(keys).toEqual(['method', 'destination', 'signingStyle', 'teamID', 'manageAppVersionAndBuildNumber'])
  })
  it('is asked of this Xcode first, by the names it gives', () => {
    const help = ['Available keys for -exportOptionsPlist:', '', '\tdestination : String', '\t\tDetermines whether the app is exported locally or uploaded to Apple. Options are export or upload.', '\tmanageAppVersionAndBuildNumber : Bool', '\tmethod : String', '\t\tAvailable options: app-store-connect, release-testing', '\tsigningStyle : String', '\tteamID : String'].join('\n')
    const { keys } = exportOptions(TEAM)
    expect(unknownIn(help, keys)).toEqual([])
    expect(unknownIn(help.replace('app-store-connect', 'app-store'), keys)).toEqual(['app-store-connect'])
    expect(unknownIn(help.replace('\tteamID : String', ''), keys)).toEqual(['teamID'])
    expect(unknownIn('', keys)).toEqual([...keys, 'app-store-connect', 'upload'])
  })
  it('reads a help that is written as an error, as xcodebuild writes its own', () => {
    expect(said(process.execPath, ['-e', 'console.log("out"); console.error("err")'])).toBe('out\nerr\n')
    expect(said('no-such-command', [])).toBe('')
    expect(read('scripts/mobile-release/iphone.mjs')).toContain("unknownIn(said('xcodebuild', ['-help']), options.keys)")
  })
  it('says nobody’s team', () => expect(without(`team ${TEAM}, again ${TEAM}`, TEAM)).toBe('team ••••••••••, again ••••••••••'))
})

it('signs nothing itself, and sends nothing it is not told to', () => {
  const [android, iphone] = ['android', 'iphone'].map((n) => read(`scripts/mobile-release/${n}.mjs`))
  expect(android).not.toMatch(/storepass|keypass|storePassword/)
  expect(android).toContain(`-P\${UPLOAD}`)
  expect(iphone.indexOf("includes('--upload')")).toBeGreaterThan(-1)
  expect(iphone.indexOf('if (!upload)')).toBeLessThan(iphone.indexOf("'-exportArchive'"))
})
