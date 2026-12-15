// A copy installed on a macOS the next release no longer runs on must not be offered that release: it would install,
// and then not open. electron-updater skips an update whose feed names a minimumSystemVersion above os.release(),
// which on macOS is the Darwin kernel's version, not the macOS one.
import { describe, it, expect } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { darwinFloor, withMinimumSystemVersion } from './feed-minimum-os.mjs'
import { removeFixture } from '../src/core/testFixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

const FEED = `version: 1.6.0
files:
  - url: astera-1.6.0-universal-mac.zip
    sha512: abc==
    size: 10
path: astera-1.6.0-universal-mac.zip
sha512: abc==
releaseDate: '2026-12-15T00:00:00.000Z'
`

describe('the macOS update feed names the oldest system the release opens on', () => {
  it('turns a macOS version into the Darwin version os.release() reports there', () => {
    expect(darwinFloor('11.0')).toBe('20.0.0')
    expect(darwinFloor('12.0')).toBe('21.0.0')
    expect(darwinFloor('13.0')).toBe('22.0.0')
    expect(darwinFloor('15.0')).toBe('24.0.0')
    // Apple went from macOS 15 to macOS 26, and Darwin from 24 to 25
    expect(darwinFloor('26.0')).toBe('25.0.0')
    expect(darwinFloor('27')).toBe('26.0.0')
  })

  it('lets every release of a minimum macOS through, even when the minimum names a point release', () => {
    // macOS 13.0 itself reports Darwin 22.1.0, so the floor is the major alone
    expect(darwinFloor('13.5')).toBe('22.0.0')
  })

  it('refuses what it cannot place', () => {
    for (const v of ['', '10.15', '16.0', '25.0', 'Ventura', '13.x']) expect(() => darwinFloor(v)).toThrow()
  })

  it('adds the field and keeps the rest of the feed as it was', () => {
    const out = withMinimumSystemVersion(FEED, '22.0.0')
    expect(out).toBe(FEED + 'minimumSystemVersion: 22.0.0\n')
  })

  it('replaces a value already there rather than adding a second', () => {
    const once = withMinimumSystemVersion(FEED, '21.0.0')
    const twice = withMinimumSystemVersion(once, '22.0.0')
    expect(twice.match(/minimumSystemVersion/g)).toHaveLength(1)
    expect(twice).toContain('minimumSystemVersion: 22.0.0\n')
  })

  it('writes the feed in place from the command line', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'astera-feed-'))
    try {
      const feed = path.join(dir, 'latest-mac.yml')
      writeFileSync(feed, FEED)
      execFileSync(process.execPath, [path.join(here, 'feed-minimum-os.mjs'), feed, '13.0'])
      expect(readFileSync(feed, 'utf8')).toBe(FEED + 'minimumSystemVersion: 22.0.0\n')
      const bad = spawnSync(process.execPath, [path.join(here, 'feed-minimum-os.mjs'), feed, 'Ventura'], { encoding: 'utf8' })
      expect(bad.status).toBe(1)
      expect(readFileSync(feed, 'utf8')).toBe(FEED + 'minimumSystemVersion: 22.0.0\n')
    } finally {
      removeFixture(dir)
    }
  })

  it('runs in the release, on both the signed and the ad-hoc path, before the feed is uploaded', () => {
    const release = readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8')
    const step = release.indexOf('node scripts/feed-minimum-os.mjs dist-installer/latest-mac.yml')
    expect(step).toBeGreaterThan(release.indexOf('name: Build ad-hoc signed package'))
    expect(step).toBeLessThan(release.indexOf('name: release-macos'))
    // read from the app that was built, so a newer Electron that raises the minimum raises the feed's with it
    expect(release).toMatch(/plutil -extract LSMinimumSystemVersion raw "\$app\/Contents\/Info\.plist"/)
    const stepBlock = release.slice(release.lastIndexOf('- name:', step), step)
    expect(stepBlock).not.toMatch(/\bif:/)
  })
})
