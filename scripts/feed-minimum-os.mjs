// Writes the oldest system a macOS release opens on into its update feed (latest-mac.yml).
//
// A copy installed on a macOS the release no longer supports still reads this feed. Offered the update, it would
// download and install it and then fail to open (Electron 44 dropped macOS 12). electron-updater skips an update whose
// feed names a minimumSystemVersion above os.release() (AppUpdater.checkIfUpdateSupported), and on macOS
// os.release() is the Darwin kernel's version, so that is what the field must hold. electron-builder does not write
// it. release.yml reads the macOS minimum from the app it built:
//
//   node scripts/feed-minimum-os.mjs dist-installer/latest-mac.yml 13.0     adds minimumSystemVersion: 22.0.0
import { readFileSync, writeFileSync } from 'node:fs'
import { isMain } from './build-packages.mjs'

/** The Darwin version os.release() reports on the first release of a macOS major. macOS 11 to 15 run Darwin 20 to 24;
 *  Apple then went to macOS 26 on Darwin 25. Only the major counts: macOS 13.0 itself reports Darwin 22.1.0, so a
 *  floor of 22.0.0 lets every macOS 13 through and keeps every macOS 12 (Darwin 21) out. */
export function darwinFloor(macos) {
  const m = /^(\d+)(?:\.\d+){0,2}$/.exec(macos)
  const major = m ? Number(m[1]) : NaN
  if (major >= 11 && major <= 15) return `${major + 9}.0.0`
  if (major >= 26) return `${major - 1}.0.0`
  throw new Error(`cannot place macOS "${macos}" on a Darwin version`)
}

/** The feed with minimumSystemVersion set, replacing a value already there; nothing else changes. */
export function withMinimumSystemVersion(feed, darwin) {
  const line = `minimumSystemVersion: ${darwin}\n`
  if (/^minimumSystemVersion:.*\n?/m.test(feed)) return feed.replace(/^minimumSystemVersion:.*\n?/m, line)
  return (feed.endsWith('\n') || feed === '' ? feed : feed + '\n') + line
}

if (isMain(process.argv[1], import.meta.url)) {
  const [feed, macos] = process.argv.slice(2)
  try {
    if (!feed || !macos) throw new Error('usage: feed-minimum-os.mjs <latest-mac.yml> <macOS minimum, e.g. 13.0>')
    const darwin = darwinFloor(macos)
    writeFileSync(feed, withMinimumSystemVersion(readFileSync(feed, 'utf8'), darwin))
    process.stdout.write(`${feed}: minimumSystemVersion ${darwin} (macOS ${macos})\n`)
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`)
    process.exitCode = 1
  }
}
